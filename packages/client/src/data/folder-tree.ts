/**
 * Folder shapes as the catalog returns them. They live with the data rather than with the module that renders the tree, so the action layer can describe a
 * folder without depending on the admin feature.
 */
export type FolderCatalogEntry = {
  id: string;
  slug: string;
  label: string;
  parentId: string | null;
};

export type FolderSelectOption = {
  id: string;
  label: string;
  depth: number;
};
