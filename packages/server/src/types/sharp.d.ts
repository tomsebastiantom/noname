declare module "sharp" {
  const sharp: (
    input?: Buffer | ArrayBuffer | Uint8Array | string,
    options?: Record<string, unknown>,
  ) => any;
  export default sharp;
}
