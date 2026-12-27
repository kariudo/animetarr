import { UI_HEADER, UI_NAME } from "../services/auth";

/** Sends requests as the UI does, and keeps the cookies it gets. */
export function openBrowser(baseUrl: string) {
  const jar = new Map<string, string>();
  const send = async (
    method: string,
    path: string,
    headers: Record<string, string> = {},
    body?: unknown
  ) => {
    const response = await fetch(baseUrl + path, {
      method,
      headers: {
        [UI_HEADER]: UI_NAME,
        "content-type": "application/json",
        cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const cookies = response.headers.getSetCookie();
    for (const cookie of cookies) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie) ?? [];
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    return { status: response.status, headers: response.headers, cookies, text: await response.text() };
  };
  return { jar, send };
}
