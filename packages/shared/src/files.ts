export interface ExchangeEntry {
  id: string;
  parentId: string | null;
  name: string;
  kind: "file" | "folder";
  size: number;
  createdAt: string;
  complete: boolean;
  lastModified: number;
  uploadedBytes: number;
}

export interface ExchangeListing {
  entries: ExchangeEntry[];
  breadcrumbs: Array<{ id: string; name: string }>;
  storage: { totalBytes: number; freeBytes: number; reserveBytes: number };
  chunkSize: number;
}
