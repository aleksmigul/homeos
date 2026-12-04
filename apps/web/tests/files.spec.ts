import crypto from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import type { ExchangeEntry } from '@homeos/shared';

const chunkSize = 512 * 1024;
async function setup(page: Page, initial: ExchangeEntry[] = [], loseFirstResponse = false) {
  let entries = [...initial];
  const offsets: number[] = [];
  let lost = false;
  let recoveryLost = false;
  let completionLost = false;
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === '/api/auth/config') return route.fulfill({ json: { googleClientId: '' } });
    if (path === '/api/auth/me') return route.fulfill({ json: { user: { email: 'alice@example.com', name: 'Alice' } } });
    if (path === '/api/files' && request.method() === 'GET') {
      const parentId = url.searchParams.get('parentId');
      const breadcrumbs: Array<{ id: string; name: string }> = [];
      let current = entries.find(entry => entry.id === parentId);
      while (current) { breadcrumbs.unshift({ id: current.id, name: current.name }); current = entries.find(entry => entry.id === current!.parentId); }
      return route.fulfill({ json: { entries: entries.filter(entry => entry.parentId === parentId), breadcrumbs, storage: { freeBytes: 81 * 1024 ** 3, totalBytes: 96 * 1024 ** 3, reserveBytes: 1024 ** 3 }, chunkSize } });
    }
    if (path === '/api/files/folders' || path === '/api/files/uploads') {
      const input = request.postDataJSON();
      let entry = entries.find(entry => entry.name === input.name && entry.parentId === (input.parentId ?? null));
      if (!entry) {
        entry = { id: crypto.randomUUID(), parentId: input.parentId ?? null, name: input.name, kind: path.endsWith('folders') ? 'folder' : 'file', size: input.size ?? 0, complete: path.endsWith('folders'), uploadedBytes: 0, lastModified: input.lastModified ?? 0, createdAt: new Date().toISOString() };
        entries.push(entry);
      }
      return route.fulfill({ status: 201, json: { entry } });
    }
    const match = path.match(/^\/api\/files\/uploads\/([^/]+)(\/complete)?$/);
    if (match) {
      const entry = entries.find(entry => entry.id === match[1])!;
      if (request.method() === 'PUT') {
        const offset = Number(request.headers()['x-upload-offset']); offsets.push(offset);
        if (offset !== entry.uploadedBytes) return route.fulfill({ status: 409, json: { error: 'Offset changed' } });
        const bytes = request.postDataBuffer()!; expect(bytes.length).toBeLessThanOrEqual(chunkSize);
        entry.uploadedBytes += bytes.length;
        if (loseFirstResponse && !lost) { lost = true; return route.abort('connectionreset'); }
        return route.fulfill({ json: { offset: entry.uploadedBytes } });
      }
      if (match[2]) {
        entry.complete = true;
        if (loseFirstResponse && !completionLost) { completionLost = true; return route.abort('connectionreset'); }
      } else if (loseFirstResponse && lost && !recoveryLost) {
        recoveryLost = true; return route.abort('connectionreset');
      }
      return route.fulfill({ json: { entry } });
    }
    if (path.startsWith('/api/files/') && request.method() === 'DELETE') {
      entries = entries.filter(entry => entry.id !== path.split('/').at(-1));
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: { travelPlans: [], checklists: [], streams: [], current: [], archived: [], todoLists: [], sharedTodoList: { id: 'shared' }, emails: [], chores: [] } });
  });
  return { offsets, entries: () => entries };
}

test('creates folders, uploads in chunks, recovers a lost response, and deletes files', async ({ page }) => {
  const mock = await setup(page, [], true);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/files');
  await expect(page.getByRole('heading', { name: 'Files', exact: true })).toBeVisible();
  await expect(page.getByText('81.0 GiB free')).toBeVisible();
  await page.getByRole('button', { name: 'New folder' }).click();
  await page.getByLabel('Folder name').fill('Documents');
  await page.getByRole('button', { name: 'Create folder' }).click();
  await page.getByRole('button', { name: 'Documents', exact: true }).click();
  await expect(page).toHaveURL(/\/files\/folders\//);
  await page.locator('input[type=file]').setInputFiles({ name: 'archive.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(chunkSize * 2 + 19, 3) });
  await expect(page.getByRole('status')).toHaveText('Uploaded “archive.bin”.', { timeout: 15000 });
  expect(mock.offsets).toEqual([0, 0, chunkSize, chunkSize * 2]);
  await expect(page.getByRole('link', { name: 'Download archive.bin' })).toHaveAttribute('href', /\/api\/files\/.+\/download/);
  await page.reload();
  await expect(page.getByRole('link', { name: 'archive.bin', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'All files', exact: true }).click();
  await expect(page).toHaveURL('/files');
  await page.goBack();
  await expect(page.getByRole('link', { name: 'archive.bin', exact: true })).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Delete archive.bin', exact: true }).click();
  await expect(page.getByRole('link', { name: 'archive.bin', exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('files-desktop.png'), fullPage: true });
});

test('resumes an interrupted upload from the saved offset after selecting the original file', async ({ page }) => {
  const entry: ExchangeEntry = { id: crypto.randomUUID(), parentId: null, name: 'resume.bin', kind: 'file', size: 8, complete: false, uploadedBytes: 4, lastModified: 1234, createdAt: new Date().toISOString() };
  const mock = await setup(page, [entry]);
  await page.goto('/files');
  await expect(page.getByText('Interrupted upload · 4 B saved')).toBeVisible();
  await page.locator('input[type=file]').evaluate(element => {
    const input = element as HTMLInputElement;
    const data = new DataTransfer(); data.items.add(new File(['abcdefgh'], 'resume.bin', { lastModified: 1234 }));
    input.files = data.files; input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.getByRole('status')).toHaveText('Uploaded “resume.bin”.');
  expect(mock.offsets).toEqual([4]);
});

test('mobile file list handles long names without overflowing', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const entry: ExchangeEntry = { id: crypto.randomUUID(), parentId: null, name: 'A very long archive filename with several words and a date 2026-12-04.zip', kind: 'file', size: 5 * 1024 ** 3, complete: true, uploadedBytes: 5 * 1024 ** 3, lastModified: 1234, createdAt: new Date().toISOString() };
  await setup(page, [entry]); await page.goto('/files');
  await expect(page.getByRole('heading', { name: 'Files', exact: true })).toBeVisible();
  await expect(page.getByText('5.0 GiB')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('files-mobile.png'), fullPage: true });
});
