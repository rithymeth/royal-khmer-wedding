# Smart wedding 2.1

The existing Vercel private Blob store is the only backend used by this version. It stores a small JSON state document with guest records and public wedding settings. Private reads bypass the cache; writes use ETag conditional updates and retry conflicts. Upstash Redis is no longer required. The project must have BLOB_READ_WRITE_TOKEN and WEDDING_ADMIN_KEY (production, at least 32 characters). Never commit or expose either in guest URLs.

Admin: https://royal-khmer-wedding.vercel.app/admin.html
Album: https://royal-khmer-wedding.vercel.app/album.html

Create managed guest links, confirm RSVP, send private wishes, export CSV, and generate QR PNGs within the authenticated admin page. QR generation does not use an external service. Managed links and QR codes are bearer credentials; distribute only to the intended recipients. Legacy ?g= links still work for personalization, without shared RSVP.

Settings: public announcement, RSVP open/closed, private wishes open/closed, album link mode (automatic after 26 Dec in Cambodia, on, off). Date, couple names, venue, programme and photo catalog remain in source to avoid inconsistent changes. The album uses the 51 existing public photographs, not new or private photographs. Hiding the album link does not hide existing photos.

The stored data is not exposed by GET /api/wedding, which returns only public settings. All admin reads/writes require the server-side key. Rotate the key in Vercel if it has been shared. Do not use the private invitation token in public posts or analytics. Use Vercel firewall/rate limits before mass distribution. Export records after the wedding and remove private data when no longer needed. Blob storage has usage limits/costs; monitor the project.

Tests: npm install && npm test. Mock storage tests do not replace production login/RSVP/QR testing or real iOS/Android in-app browser testing.

## Wedding Management 3.0

The state document retains version 1 and adds optional private tables, attendance, wish metadata, budgets and ledger records. Old records are normalized on read; original invitation tokens remain valid. The API uses the same private storage and conditional writes. Guest records reserve their entire maximum party size when assigned to a table. Check-in stores an absolute arrival total; a reduction requires confirmation. Staff use the authenticated admin dashboard and scan the managed QR where BarcodeDetector and camera access are supported, otherwise paste the QR URL or search by name. Never automatically count a scan as an arrival.

Import accepts UTF-8 CSV (including Excel-exported CSV) or TSV with name,maxGuests,category, up to 100 records per batch and 1000 invitations total. Duplicate names are rejected in import; legitimate same-name guests can be created individually. Categories: family, friends, colleagues, vip, other. Finances use USD cents and whole KHR separately; they are never exposed through guest endpoints. Wish favorites/read flags are reset when the wish changes. Existing wishes do not have invented submission dates. Manual private JSON export, CSV and browser printing are available. Automatic backups, firewall/login rate limiting, private replies, native XLSX import and publicly displayed wishes are not enabled. Native QR camera scanning depends on browser support. The Vercel build runs the mock-storage backend tests before publishing. Before wedding use, test with real devices and a small managed guest group.

## Payment QR (3.1)

Open Payment QR in the private admin dashboard. Upload an original PNG or JPEG bank-issued payment QR (maximum 1 MiB; 64–4096 pixels per side), enter the account holder name, and optionally specify bank and currency. Saving with the visibility switch off keeps the QR private. Enabling requires explicit publication confirmation. Guests see an optional gift section near the wishes/footer and can save the original image. Only the enabled, current image revision can be retrieved by the public route; disabling or replacing it invalidates prior image URLs. Verify a real QR with your banking app and confirm the recipient before sharing. This is an image display feature, not a payment gateway: no payment verification, transaction handling, or automatic finance entry. The bounded image is stored in the existing private state document; public settings expose only published metadata, not guest records or image bytes. Admin list and private backup include the uploaded image. Previously downloaded copies cannot be revoked.
