/**
 * Action error results stay data: the server/transport message when there is one, otherwise a stable machine code.
 * The catalog component that renders the state resolves the code to its own flat label prop
 * (`spec-driven-ui`: no user-visible copy in action handlers).
 */
export function actionError(error: unknown, fallbackCode: string): string {
  return error instanceof Error && error.message ? error.message : fallbackCode;
}
