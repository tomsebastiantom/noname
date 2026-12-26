export type CatalogSetState = (path: string, value: unknown) => void;

export type CatalogActionHandler<TResult = void> = (
  params: unknown,
  setState: CatalogSetState,
  state: Record<string, unknown>,
) => Promise<TResult>;

export type CatalogActionMap = Record<string, CatalogActionHandler<unknown>>;
