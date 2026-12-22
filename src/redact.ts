// Form posts and query strings write a space as "+".
const formEncode = (value: string) => new URLSearchParams({ v: value }).toString().slice(2);

export function redact(text: string, secrets: string[]): string {
  const forms = secrets
    .filter((secret) => secret !== "")
    .flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret.toWellFormed()), formEncode(secret)])
    .sort((a, b) => b.length - a.length);
  return forms.reduce((result, form) => result.replaceAll(form, "[redacted]"), text);
}
