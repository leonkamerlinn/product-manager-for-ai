const COLOURS = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;
const ADDRESS = /\bhttps?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(:\d+)?(\/[^\s"'<>),]*)?(?![\w.-])/;

/** The first address on this Mac in what a dev server printed; null when there is none yet. */
export function addressIn(output: string): string | null {
  const found = ADDRESS.exec(output.replace(COLOURS, ''))?.[0];
  // "Every address of this Mac" is no place to go to.
  return found ? found.replace(/\/\/(0\.0\.0\.0|\[::1?\])/, '//localhost').replace(/[.,;]+$/, '') : null;
}
