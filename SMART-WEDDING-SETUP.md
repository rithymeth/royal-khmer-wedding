# Smart wedding setup

The public invitation remains static and works without online storage. The managed RSVP and private guestbook use a Vercel Node function at /api/wedding with a private Upstash Redis database. No credentials are committed.

1. Create or connect a private Upstash Redis database dedicated to this wedding in Vercel Marketplace, review costs and configure UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN for Production in the wedding project. Do not use a public database.
2. Configure WEDDING_ADMIN_KEY as a strong unique random secret of at least 32 characters in Vercel Production. Keep it in a password manager; do not share it or paste it into public code.
3. Redeploy production. Open /admin.html and unlock with the admin key. Create a managed invitation and send its private URL to the intended guest. Old ?g= links still personalize the site but do not authorize online RSVP.
4. Test a managed link on iOS and Android: confirm and revise RSVP, send a wish, refresh dashboard, export CSV, then revoke the test guest. Do not distribute private URLs or exports publicly. A revoked link no longer gives access.

Guest submissions replace that invitation's previous RSVP or wish; the data is not publicly listed. The dashboard is not advertised on the guest page. Stored wishes and guest data are private, and revoking an invitation removes its record. Use Vercel firewall/rate limits before wide distribution and rotate the admin key if leaked. After the wedding, export the data and remove the database when no longer needed. QR generation, admin-editable wedding metadata and a hosted photo album are not implemented in this update.
