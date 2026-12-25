import { expect, test, type Page } from '@playwright/test';

async function openTravel(page: Page, notes = 'Original notes') {
  const row = {
    id: 'day', planId: 'trip', date: '2027-01-05', theme: 'Old town', hotel: 'City hotel',
    notes, sortOrder: 0, updatedAt: '2027-01-05T00:00:00Z',
  };
  const plan = { id: 'trip', title: 'Winter trip', startDate: row.date, endDate: row.date, rowCount: 1, updatedAt: row.updatedAt, rows: [row] };
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/config') return route.fulfill({ json: { googleClientId: '' } });
    if (path === '/api/auth/me') return route.fulfill({ json: { user: { email: 'test@example.com', name: 'Test' } } });
    if (path === '/api/travel-plans') return route.fulfill({ json: { travelPlans: [plan] } });
    if (path === '/api/travel-plans/trip') return route.fulfill({ json: { travelPlan: plan } });
    if (path === '/api/travel-rows/day' && route.request().method() === 'PATCH') {
      Object.assign(row, route.request().postDataJSON());
      return route.fulfill({ json: { travelRow: row } });
    }
    return route.fulfill({ json: { checklists: [], streams: [], items: [], emails: [], notes: [] } });
  });
  await page.goto('/travel/plans/trip');
  await page.getByRole('button', { name: 'Old town', exact: true }).click();
  return row;
}

for (const mobile of [false, true]) {
  test(`${mobile ? 'mobile' : 'desktop'} travel notes preserve typed line breaks in preview, after saving, and after reload`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const row = await openTravel(page);
    await page.getByRole('button', { name: 'Edit day 2027-01-05', exact: true }).click();
    const source = page.getByRole('textbox', { name: 'Markdown source', exact: true });
    const text = 'Breakfast at the cafe\nWalk to the museum\n\nAfternoon plans\nBoat trip';
    await source.fill('Breakfast at the cafe');
    await source.press('Control+End');
    for (const line of ['Walk to the museum', '', 'Afternoon plans', 'Boat trip']) {
      await source.press('Enter');
      if (line) await source.pressSequentially(line);
    }
    await expect(source).toHaveText(text + '\n');
    await page.getByRole('button', { name: 'Split view', exact: true }).click();
    const preview = page.getByRole('region', { name: 'Notes preview', exact: true });
    await expect(preview.locator('br')).toHaveCount(2);
    await expect(preview.locator('p')).toHaveCount(2);
    await page.getByRole('button', { name: 'Save notes', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Day notes editor', exact: true }).getByRole('status')).toHaveText('Saved');
    expect(row.notes).toBe(text + '\n');
    await page.getByRole('button', { name: 'Back to itinerary', exact: true }).click();

    const saved = page.getByRole('region', { name: 'Travel itinerary table', exact: true }).locator('.rich-notes');
    await expect(saved.locator('br')).toHaveCount(2);
    await expect(saved.locator('p')).toHaveCount(2);
    const positions = await saved.locator('p').first().evaluate(element => {
      function top(word: string) {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          const start = node.textContent!.indexOf(word);
          if (start < 0) continue;
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, start + word.length);
          return range.getBoundingClientRect().top;
        }
        throw new Error(`Missing text: ${word}`);
      }
      return [top('Breakfast'), top('Walk')];
    });
    expect(positions[1]).toBeGreaterThan(positions[0]);
    await page.screenshot({ path: test.info().outputPath(`travel-line-breaks-${mobile ? 'mobile' : 'desktop'}.png`), fullPage: true });

    await page.reload();
    await page.getByRole('button', { name: 'Old town', exact: true }).click();
    await expect(saved.locator('br')).toHaveCount(2);
    await page.getByRole('button', { name: 'Edit day 2027-01-05', exact: true }).click();
    await expect(source).toHaveText(text + '\n');
  });
}

test('line-break rendering preserves Markdown formatting, lists, tables and code', async ({ page }) => {
  await openTravel(page, [
    '**Breakfast**\n[Walk](https://example.com/walk)',
    '- Museum\n  Buy tickets\n- Lunch',
    '| Time | Plan |\n| --- | --- |\n| 10:00 | Museum |',
    '```text\nFirst code line\nSecond code line\n```',
    '`inline code`',
  ].join('\n\n'));
  const saved = page.getByRole('region', { name: 'Travel itinerary table', exact: true }).locator('.rich-notes');
  await expect(saved.locator('p').first().locator('br')).toHaveCount(1);
  await expect(saved.locator('strong')).toHaveText('Breakfast');
  await expect(saved.getByRole('link', { name: 'Walk', exact: true })).toHaveAttribute('href', 'https://example.com/walk');
  await expect(saved.locator('li')).toHaveCount(2);
  await expect(saved.locator('li').first().locator('br')).toHaveCount(1);
  await expect(saved.locator('table')).toHaveCount(1);
  await expect(saved.locator('th')).toHaveText(['Time', 'Plan']);
  await expect(saved.locator('pre code')).toHaveText('First code line\nSecond code line\n');
  await expect(saved.locator('pre br, code br')).toHaveCount(0);
  await expect(saved.locator('p > code')).toHaveText('inline code');
});
