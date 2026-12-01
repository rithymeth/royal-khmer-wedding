# Smart wedding 2.1

The existing Vercel private Blob store is the only backend used by this version. It stores a small JSON state document with guest records and public wedding settings. Private reads bypass the cache; writes use ETag conditional updates and retry conflicts. Upstash Redis is no longer required. The project must have BLOB_READ_WRITE_TOKEN and WEDDING_ADMIN_KEY (production, at least 32 characters). Never commit or expose either in guest URLs.

Admin: https://royal-khmer-wedding.vercel.app/admin.html
Album: https://royal-khmer-wedding.vercel.app/album.html

Create managed guest links, confirm RSVP, send private wishes, export CSV, and generate QR PNGs within the authenticated admin page. QR generation does not use an external service. Managed links and QR codes are bearer credentials; distribute only to the intended recipients. Legacy ?g= links still work for personalization, without shared RSVP.

Settings: public announcement, RSVP open/closed, private wishes open/closed, album link mode (automatic after 26 Dec in Cambodia, on, off). Date, couple names, venue, programme and photo catalog remain in source to avoid inconsistent changes. The album uses the 51 existing public photographs, not new or private photographs. Hiding the album link does not hide existing photos.

The stored data is not exposed by GET /api/wedding, which returns only public settings. All admin reads/writes require the server-side key. Rotate the key in Vercel if it has been shared. Do not use the private invitation token in public posts or analytics. Use Vercel firewall/rate limits before mass distribution. Export records after the wedding and remove private data when no longer needed. Blob storage has usage limits/costs; monitor the project.

Tests: npm install && npm test. Mock storage tests do not replace production login/RSVP/QR testing or real iOS/Android in-app browser testing.
