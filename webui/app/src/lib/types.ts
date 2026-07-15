export interface HistoryItem {
  id?: number;
  query: string;
  url: string;
  title: string;
  updated_at?: string;
  added?: number;
  add_count?: number;
  favicon?: string;
  text?: string;
  images?: Array<{ src: string; alt?: string; title?: string }>;
}

export interface DocumentVersion {
  id: number;
  created_at: string;
  html_diff: string;
  text_diff: string;
}
