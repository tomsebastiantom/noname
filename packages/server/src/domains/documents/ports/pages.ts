import type { DocumentDTO } from "./common";

export interface PageTreePageRef {
  id: string;
  slug: Record<string, string>;
  pageId: string;
}

export interface PageTreeDTO extends DocumentDTO {
  type: "page_tree";
}

export interface PageDTO extends DocumentDTO {
  type: "page";
}

export interface ResolvedRoute {
  pageId: string;
  layoutRef: string;
  contentRef: string;
  locale: string;
}

// ---------------------------------------------------------------------------
// Unified storage (type registry).
// ---------------------------------------------------------------------------

export interface UpsertPageInput {
  layoutRef: string;
  contentRef?: string | null;
}

export interface MainTreeView {
  id: string;
  status: string;
  pages: PageTreePageRef[];
}

export interface RoutingPageView {
  id: string;
  key: string;
  status: string;
  layoutRef: string;
  contentRef: string;
}

export interface PageTreeService {
  resolveByUrl(orgId: string, url: string, locale: string): Promise<ResolvedRoute | null>;
  getMainTree(orgId: string): Promise<MainTreeView | null>;
  listRoutingPages(orgId: string): Promise<RoutingPageView[]>;
  getRoutingPage(orgId: string, pageKey: string): Promise<RoutingPageView | null>;
  upsertMainTree(orgId: string, pages: PageTreePageRef[]): Promise<PageTreeDTO>;
  upsertPage(orgId: string, pageKey: string, input: UpsertPageInput): Promise<PageDTO>;
}
