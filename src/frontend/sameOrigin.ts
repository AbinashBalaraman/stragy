/** Same-origin URL for a frontend path, safe under basic-auth userinfo.
 *
 * A desk opened as `http://user:pass@host/` keeps that userinfo in
 * `document.baseURI`, and Chromium then refuses to construct Request or
 * EventSource objects for relative URLs ("...URL that includes credentials"),
 * breaking every same-origin API call. Relative paths are untouched in the
 * normal case; when the base URL carries userinfo the path resolves against
 * `location.origin`, which never includes it.
 */
export function sameOrigin(path: string): string {
  if (!document.baseURI.includes('@')) return path;
  return new URL(path, window.location.origin).toString();
}
