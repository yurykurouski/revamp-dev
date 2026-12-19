# Revamp Data Processing Agreement (platform and studio)

**Version 1.0**. **Effective 2026-12-19**.

Reviewed by a lawyer on 2026-12-19.

Between **[Operator legal name]**, **[Operator address]** (the "Platform", privacy contact **[privacy contact email]**) and the web design studio that accepts it when it registers or joins (the "Studio"). Governing law and courts: **[governing law and courts to be completed]**. Liability: **[liability clause to be completed]**.

## 1. Roles

* **The Studio's workspace.** The Studio decides why and how personal data is used in its own workspace: its leads, the audits and prototype pages prepared for them, its email campaigns, its outbox and the events of its campaigns. For this data the **Studio is the controller and the Platform is the processor** (Art. 28 GDPR).
* **The Platform's own data.** The Platform decides the purposes and means for the shared registry of businesses and the opt-out list, the public owner check and owner consent flow, the market of lots and the demand it shows, and the accounts of platform users. For this data the **Platform is an independent controller**. It is not a joint controller with the Studio: the Studio does not decide the purposes or means of these processes, and the Platform does not decide how the Studio uses its leads. The Platform's privacy notice (`docs/legal/privacy-notice.md`, published at `/privacy`) covers this data.
* **After a lot is bought or an owner consents.** The Studio receives a contact it may use under the contact right it bought. From then on the Studio is the controller of its own outreach to that contact and must give the contact the information required by Art. 14 GDPR in its first email.

## 2. Subject matter and duration

The Platform processes personal data for the Studio to provide the Revamp service: audit of public websites, design of prototype pages, preparation, approval and recording of outreach emails, and tracking of opens and clicks. The agreement lasts as long as the Studio has an account.

## 3. Obligations of the Platform as processor (Art. 28(3) GDPR)

1. **Documented instructions.** The Platform processes the Studio's data only on the Studio's instructions given through the product and this agreement, unless law requires otherwise; it tells the Studio first if it believes an instruction breaks the law.
2. **Confidentiality.** Persons who process the data are bound by confidentiality.
3. **Security.** The Platform applies the measures in Annex II (Art. 32 GDPR).
4. **Sub-processors.** The Studio gives general authorisation to the sub-processors in Annex III. The Platform gives notice of any change at least 14 days before it takes effect; the Studio may object in writing within that time, and if the parties cannot agree the Studio may end the agreement.
5. **Assistance.** The Platform helps the Studio, as far as possible, to answer requests of data subjects and to carry out security, breach notification, impact assessment and consultation duties.
6. **Personal data breach.** The Platform notifies the Studio without undue delay and at most **48 hours** after becoming aware of a breach that affects the Studio's data, with the information it has.
7. **End of service.** On request the Platform exports the Studio's data. Within **30 days** after the end of the agreement it deletes the Studio's workspace data, except the opt-out entries of the registry (which are the Platform's own data and must remain so that an opt-out holds) and records that law requires, such as accounting records.
8. **Audits and information.** The Platform gives the Studio the information needed to show compliance and allows reasonable audits once a year with 30 days' notice, in working hours, at the Studio's cost.
9. **Human approval.** No email is sent unless a person at the Studio approves it, and every email carries a one-click unsubscribe.

## 4. Obligations of the Studio as controller

The Studio makes sure it has a legal basis for its outreach, follows the e-marketing law of the country of the recipient (see the Platform's guidance for Poland and Lithuania), honours opt-outs, answers requests of data subjects about its own data, and does not upload data it has no right to process.

## 5. Changes

The Platform may change this agreement by giving the Studio 30 days' notice; the Studio may end the agreement before the change takes effect.

## Annex I. Details of the processing

| Item | Description |
|---|---|
| Subjects | Owners, staff and contact persons of local businesses (including sole traders); recipients of the Studio's emails; the Studio's own users |
| Categories of data | Business name, address, email address, phone number, contact person's name when published; website text, images, screenshots and audit measurements; email content; tracking events (event type, time, hashed IP address, user agent); studio user email and name |
| Special categories | None intended |
| Purposes | Auditing websites, preparing prototype pages, preparing and recording approved outreach emails, measuring opens and clicks |
| Duration | The term of the agreement; retention periods are those of section 5 of the privacy notice |

## Annex II. Technical and organisational measures

* **Tenant isolation.** Each studio's data carries its `tenantId`; the API reads it only through the tenant scope, and a test fails on a direct query. Another studio's record answers the same 404 as a missing one.
* **Database access.** MongoDB runs with access control under least-privilege users; the application does not use an administrator account.
* **Passwords and tokens.** Passwords are hashed with scrypt; invitation, view and withdrawal tokens are stored only as SHA-256 hashes.
* **IP addresses.** Visitor IP addresses of tracking events are stored as a salted SHA-256 hash (truncated), owner request IP addresses as an HMAC.
* **Transport.** TLS 1.2 or 1.3 with HSTS in production.
* **Separation of generated pages.** Generated prototype pages are served from a separate files host name, never from the dashboard's, and are previewed in a sandboxed frame.
* **Containers.** Containers run without extra privileges and with all Linux capabilities dropped, read-only where possible; images are scanned for known vulnerabilities.
* **Model use.** The language model never receives contact values from our software, and the generated page uses placeholders that code fills with checked data.
* **Human approval.** A person approves every email. Email delivery is simulated at this stage.
* **Backups.** A daily backup of the database and stored files is kept on the same server (the newest 7 copies) and then overwritten; no copy is kept elsewhere. After a restore, erasures and opt-outs recorded since the backup are applied again.
* **Logs.** Container logs rotate (5 files of 20 MB); the optional monitoring log store keeps 72 hours.
* **Known gaps** (planned, see the internal privacy document): tracking events have no automatic expiry; the hash salt has a default in code; some worker log lines show a recipient address; there is no tool yet to erase or export one record.

## Annex III. Sub-processors

| Sub-processor | Purpose | Location |
|---|---|---|
| Hetzner Online GmbH | Server hosting | Germany |
| Anthropic, OpenAI, Google (Gemini) | Design critique and prototype page drafting; one of them per job | United States (EU-US Data Privacy Framework or Standard Contractual Clauses in the provider's data processing terms) |
| Stripe | Payments for lots (test mode today) | United States (EU-US Data Privacy Framework or Standard Contractual Clauses in the provider's data processing terms) |
| Cloudflare (Turnstile) | Captcha of the public check | United States (EU-US Data Privacy Framework or Standard Contractual Clauses in the provider's data processing terms) |

OpenStreetMap Nominatim and Overpass and Google Places receive search areas and business types, not personal data, and are sources rather than sub-processors.
