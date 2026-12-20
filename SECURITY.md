# Security

Thank you for helping keep Dada Page and the people who use it safe.

## Report a vulnerability

Please **do not open a public issue**. Use GitHub's private reporting instead:
the **Security** tab of this repository, then **Report a vulnerability**,
or write to [contact@hint3rland.com](mailto:contact@hint3rland.com).

Tell us what you found, how to reproduce it, and what an attacker could do with it.
We answer within 5 working days and keep you informed until it is fixed.
We credit you in the release notes if you wish.

## Supported versions

Only the latest release gets security fixes while the project is young.

## How Dada Page is built to be safe

- Page content is served from a **separate domain**, so a page can never read your session.
- Pages run in a sandbox; scripts and styles from other websites are blocked.
- Sign-in is OpenID Connect and OAuth with PKCE. Agents get short tokens tied to one person and one agent,
  and a person can cut an agent's access at any time.
- Session cookies are `HttpOnly`, `Secure` and `SameSite=Lax`; form posts also check the origin.
- Passwords (self-host without e-mail) are hashed with scrypt, and repeated wrong guesses are slowed down.
- Sign-in codes expire, are single use and allow 5 attempts.
