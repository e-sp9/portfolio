// The address rules of the release notice on /omnis, the same in the form
// (omnis-waitlist.ts) and in the Worker (waitlist-api.ts).

/** The longest address taken (RFC 5321: 254 characters in a path) */
export const MAX_EMAIL = 254;

// The HTML spec's rule for <input type="email">, with a dot required in the domain
// (a top-level domain of letters): user@localhost is not an address to send to.
const EMAIL = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;

/** The address as typed, without the spaces around it */
export const trimEmail = (value: string) => value.trim();

/** The key an address is kept under: trimmed and in lower case, so one person is one row */
export const normalizeEmail = (value: string) => trimEmail(value).toLowerCase();

export function isValidEmail(value: string): boolean {
    const email = trimEmail(value);
    return email.length <= MAX_EMAIL && EMAIL.test(email);
}
