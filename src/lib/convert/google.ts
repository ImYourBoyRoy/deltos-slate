// ./src/lib/convert/google.ts
// A first look at a pasted link, for the dialog's button. Rust makes the real check.
export function looksLikeGoogleLink(text: string): boolean {
  return /^(?:https:\/\/)?docs\.google\.com\/(?:document|spreadsheets|presentation)\/(?:u\/\d+\/)?d\/[\w-]{20,}/.test(text.trim());
}
