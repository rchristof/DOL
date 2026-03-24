const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function normalizeBase64(input: string) {
  const sanitized = input.replace(/-/g, "+").replace(/_/g, "/");
  const paddingLength = (4 - (sanitized.length % 4 || 4)) % 4;
  return `${sanitized}${"=".repeat(paddingLength)}`;
}

export function bytesToBase64(bytes: Uint8Array) {
  let output = "";

  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1] ?? 0;
    const third = bytes[index + 2] ?? 0;
    const chunk = (first << 16) | (second << 8) | third;

    output += BASE64_ALPHABET[(chunk >> 18) & 0x3f];
    output += BASE64_ALPHABET[(chunk >> 12) & 0x3f];
    output += index + 1 < bytes.length ? BASE64_ALPHABET[(chunk >> 6) & 0x3f] : "=";
    output += index + 2 < bytes.length ? BASE64_ALPHABET[chunk & 0x3f] : "=";
  }

  return output;
}

export function bytesToBase64Url(bytes: Uint8Array) {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64ToBytes(value: string) {
  const normalized = normalizeBase64(value);
  const bytes: number[] = [];

  for (let index = 0; index < normalized.length; index += 4) {
    const chars = normalized.slice(index, index + 4);
    const values = chars.split("").map((char) => (char === "=" ? 0 : BASE64_ALPHABET.indexOf(char)));
    const chunk = (values[0] << 18) | (values[1] << 12) | (values[2] << 6) | values[3];

    bytes.push((chunk >> 16) & 0xff);

    if (chars[2] !== "=") {
      bytes.push((chunk >> 8) & 0xff);
    }

    if (chars[3] !== "=") {
      bytes.push(chunk & 0xff);
    }
  }

  return Uint8Array.from(bytes);
}

export function base64UrlToBytes(value: string) {
  return base64ToBytes(value);
}
