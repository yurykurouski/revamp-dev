# Revamp Privacy Notice

**Version 1.5**. **Effective 2026-12-19**.

**This is a draft written for a diploma project. It is not legal advice and has not been reviewed by a lawyer. A lawyer must review it before any real launch.**

## 1. Who we are and how to contact us

Revamp is a web platform that audits the public websites of small local businesses, prepares a redesigned prototype page for them, and helps web design studios contact those businesses. The platform is run by **[Operator legal name]**, **[Operator address]** (the "Operator", "we"). Privacy contact: **[privacy contact email]**.

Two kinds of controller are involved:

* **The Operator** is the controller of the platform's own data: the shared registry of businesses and opt-outs, the website check that a business owner can run, owner consents, studio accounts, payments for lots and the security of the platform.
* **Each web design studio** that uses Revamp is a separate controller of its own outreach: its leads, the audits and prototype pages it prepares for them, and the emails it approves. For that workspace the Operator acts only as the studio's processor.

If you received an email from a studio, the studio named in that email is the controller of that email and its contact data. You can still use the contact above or the links in the email to exercise your rights everywhere at once.

## 2. Whose data we process and where it comes from

* **Business contacts.** Small businesses whose websites we audit. We find them in public sources (OpenStreetMap through Nominatim and Overpass, and, when configured, Google Places) or because a studio or the business owner entered the website address. From the public website, using fixed software rules and never a language model, we read the business name, address, email address, phone number, the owner's or contact person's name when the site shows it, the site text, images, screenshots and technical measurements. When a business is run by a sole trader, this information identifies a natural person.
* **People who open or click our outreach emails.** If a studio sends an email, the email contains a one-pixel image and tracked links. When they load we record the event type and time, a shortened hash of the IP address (a keyed hash, HMAC-SHA-256 with a server secret, never the IP address itself) and the browser's user agent text.
* **Business owners who use the public website check.** If you enter your website on the check page, we store the address, the audit result, a keyed hash of your IP address, the email address you confirm, the exact consent text you accept (its version, language and time), and the prototype page we prepare for you.
* **Studio users.** Email address, name, a salted password hash, role, invitations, the studio's interests in markets, lot reservations and payment records (Stripe identifiers and amounts; we never see card numbers).
* **Opt-out registry.** When a business opts out we keep the business marked as opted out and a one-way hash of the opted-out email address, so that the opt-out holds for every studio.

We do not buy contact lists. We do not collect special-category data on purpose.

## 3. Why we use the data and on what legal basis

| Purpose | Data | Legal basis |
|---|---|---|
| A studio contacts a local business about a new website (prospecting, B2B) | Business contacts, audit results, prototype page, outreach email, tracking events | Legitimate interest, Art. 6(1)(f) GDPR, together with the national e-marketing rules in this section |
| The owner asks Revamp to pass the request to one studio | Check data, confirmed email, consent record | Consent, Art. 6(1)(a) GDPR |
| Studio accounts, lots, reservations and payments | Studio user data, Stripe identifiers, amounts | Contract, Art. 6(1)(b) GDPR |
| Accounting and tax records of payments | Payment and ledger records | Legal obligation, Art. 6(1)(c) GDPR |
| Security and abuse prevention (captcha, rate limits, hashed IP addresses, logs) | Hashed IP addresses, request logs | Legitimate interest, Art. 6(1)(f) GDPR |
| Keeping the opt-out registry so that an opt-out holds | Opted-out business, hash of the email address | Legal obligation and legitimate interest, Art. 6(1)(c) and (f) GDPR |

**Balancing summary for prospecting.** We use only business information that the business itself has published. The use is B2B and related to the business's own website. Every email is read and approved by a person at the studio before it leaves; nothing is sent automatically. Every email carries a one-click unsubscribe link that ends contact from every studio, and an opt-out is final. We think a business owner can reasonably expect an offer about the business's own website. You have an absolute right to object to direct marketing (section 6).

**National e-marketing rules.** Legitimate interest under the GDPR does not replace the national rules on electronic marketing messages. In Poland, prior consent is required for commercial information sent by electronic means (art. 398 of the Electronic Communications Law of 2024, which applies to subscribers and end users and, according to the commentary we found, is not limited to consumers). In Lithuania, article 81 of the Law on Electronic Communications requires prior consent for direct marketing to natural persons, including sole traders, and allows it without prior consent to legal persons if a clear, free and easy way to refuse is offered. Because of this, our rule for studios is to email a business in Poland only after its owner has consented through Revamp, and not to email a natural person (including a sole trader) in Lithuania without consent. The platform enforces this rule when a studio approves an email. Each lead has a country, taken from the discovery result, the address on the business's own site or the country code of its domain, never guessed by a model. For a business in Poland, approval is refused unless its owner has consented through Revamp. For a business in Lithuania, approval needs the owner's consent or the studio's confirmation that the business is a company and not a sole trader, and the confirmation is stored with the email. For another country, or when the country could not be found, the email is allowed on legitimate interest and carries an opt-out link. These points are summarised from secondary sources and still need a lawyer's confirmation.

## 4. Who receives the data

We share data only as needed to run the service.

* **Hosting.** The platform runs on a server of Hetzner Online GmbH in Germany (EU). Backups stay on the same server.
* **Web design studios.** A studio sees only its own workspace. After a business owner consents, exactly one studio receives the confirmed email address and the audit of that business; the notice to the owner does not name the studio, but the studio names itself in its first email.
* **Stripe.** Studios pay for lots through Stripe. Stripe receives the studio user's payment data and processes it as its own controller or as our processor depending on the service. At this stage Stripe runs in test mode.
* **Cloudflare Turnstile.** The public check page loads Cloudflare Turnstile (a captcha) from Cloudflare's servers; Cloudflare receives your browser and network data to tell humans from bots.
* **AI model providers.** To judge the design of a website and to draft a prototype page we send the public website's text, images and screenshots, and design data, to one of these providers, chosen by the studio or the Operator: Anthropic, OpenAI or Google (Gemini), or a local Claude command-line tool that itself calls Anthropic. Contacts such as phone numbers and email addresses are never put into the prompt by us and the generated page uses placeholders that our software fills in. A screenshot or a text of a page can still show a contact the business has published.
* **Map data services.** OpenStreetMap Nominatim and Overpass and, when configured, Google Places receive the search area and the type of business, not personal data.
* **Email delivery.** At this stage delivery of emails is simulated: the message is rendered and recorded in the platform, and no email provider receives any data.

**Transfers outside the EEA.** Anthropic, OpenAI, Google, Cloudflare and Stripe may process data in the United States or other countries. Where they do, the transfer relies on the EU-US Data Privacy Framework or on Standard Contractual Clauses. The Operator must confirm the safeguard of each provider before a real launch.

## 5. How long we keep it

| Data | Period |
|---|---|
| Lead contacts and audits of a studio | While the studio keeps the lead, at most 24 months after the last activity. Unusable at once after an opt-out. |
| Tracking events | 12 months, deleted automatically by the database |
| Owner request that was never confirmed | Until the request expires, plus 30 days |
| Confirmation emails to owners (the address and the confirmation link) | 90 days, deleted automatically by the database |
| Consent record | While the consent is active, then 3 years after withdrawal or end, as proof of consent |
| Record of a request about personal data (what was looked up, exported or erased, without the personal data itself) | 3 years, deleted automatically by the database |
| Opt-out entry | Indefinitely, with the least data possible, because it is needed to honour the opt-out |
| Studio user account | Until deleted, then 30 days |
| Payment and ledger records | 5 years from the end of the financial year |
| Owner prototype page | Until the owner withdraws consent or the request expires without consent |
| Server logs | 72 hours in the monitoring log store, and up to 5 rolling files of 20 MB per container on the server |
| Backups | Daily, the newest 7 copies are kept on the same server and then overwritten. Data erased or opted out after a backup is erased again when a backup is restored. No copy is kept elsewhere. |

The periods for leads, tracking events, owner requests, confirmation emails, consent records and records of requests are applied automatically: the database deletes tracking events, confirmation emails and records of requests when their period ends, and a daily job deletes leads, owner requests and consent records that have outlived theirs. Records that a payment, a right in force or an opt-out still needs are kept as described in the table.

## 6. Your rights

You have the right to access your data, to have it corrected, to have it erased, to restrict its use, to object, to receive it in a portable form and, where we rely on consent, to withdraw consent at any time without affecting what was done before.

* **Objection to direct marketing is absolute.** If you object, we stop. Use the one-click unsubscribe link in any email: it opts your business out for every studio.
* **Withdraw your consent.** The confirmation email sent to the address you confirmed contains a private withdrawal link that keeps working. After you use it no studio will contact you through Revamp.
* **Other requests.** Write to **[privacy contact email]**. We answer within one month. Today requests are handled by a person; tools to erase or export a record are planned.
* **Complaint.** You can complain to the supervisory authority: in Poland the President of the Personal Data Protection Office (UODO), in Lithuania the State Data Protection Inspectorate (VDAI), or the authority in your own country.

## 7. Automated processing

Language models help to audit a website and to draft a prototype page. They do not decide whether you are contacted. A person at the studio reviews and approves every email, and consent is given only by you. We make no decision about you with legal or similarly significant effect.

## 8. Cookies and local storage

The platform sets no advertising or analytics cookies and has no advertising trackers. The dashboard stores in your browser, on your device only: the sign-in session of a studio user, the interface language, the colour theme, the studio's model choice, the last public check started in the browser (kept 30 days so you can return to your request) and a layout preference. The check page loads Cloudflare Turnstile, which can set its own technical storage. Outreach emails contain a tracking pixel and tracked links, described in section 2.

## 9. Security

We use access control per studio, least-privilege database users, hashed passwords and tokens, hashed IP addresses, TLS in transit, a separate host name for generated pages, containers with reduced privileges, and image scanning. A person approves every email. Details are in the data processing agreement with studios.

## 10. Changes and versions

We publish changes on this page and change the version and the effective date. Earlier versions are kept in the project repository.

| Version | Date | Change |
|---|---|---|
| 1.0 | 2026-12-19 | First version |
| 1.1 | 2026-12-19 | The hash of an email recipient's IP address is a keyed hash (HMAC-SHA-256) with a server secret instead of SHA-256 with a salt |
| 1.2 | 2026-12-19 | Backups: kept 7 days on the same server and then overwritten, with no copy elsewhere; erasures and opt-outs are applied again after a restore |
| 1.3 | 2026-12-19 | The retention periods of leads, tracking events, owner requests, consent records and requests are applied automatically; new rows for confirmation emails (90 days) and records of requests about personal data (3 years) |
| 1.5 | 2026-12-19 | The national e-marketing rules are enforced by country when a studio approves an email: consent for Poland, consent or a confirmed company for Lithuania |
