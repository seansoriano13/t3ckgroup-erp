# Setting up the accreditation emails

Supplier Accreditation emails a supplier when it is invited, submits, is returned, is
approved or is rejected (#1551). The database queues each email. The
`send-accreditation-email` function sends the queue every 5 minutes through
[Resend](https://resend.com). Until the steps below are done, nothing is sent and the
emails wait in the queue.

Do staging first, then production.

## Steps for a person

1. **Make the email service account.** Open a Resend account that the company owns, not a
   personal one.
2. **Add the domain.** In Resend, add the company domain. Resend shows the DNS records it
   needs (SPF, DKIM and a return address).
3. **Add the DNS records.** Whoever controls the company domain's DNS adds those records,
   then you press Verify in Resend. Also add a DMARC record if the domain has none.
4. **Make an API key** in Resend with permission to send only.
5. **Set the secrets** in Supabase, under Edge Functions, Secrets, in each project:

   | Secret | What to put |
   | --- | --- |
   | `ACCREDITATION_EMAIL_MODE` | `test` on staging. `live` on production. Anything else, or nothing, sends nothing. |
   | `ACCREDITATION_EMAIL_API_KEY` | The Resend API key. |
   | `ACCREDITATION_EMAIL_FROM` | The sender, for example `Accreditation <no-reply@your-domain>`. |
   | `ACCREDITATION_APP_URL` | The address of this environment's app, starting with `https://`. Staging and production each have their own. |
   | `ACCREDITATION_EMAIL_TEST_TO` | Optional, test mode only: your own inbox. Without it, test emails go to Resend's test address and reach nobody. |

6. **Check the schedule's secrets.** The 5-minute job uses the `CRON_SECRET` function
   secret and the Vault secrets `project_url` and `cron_secret`, the same ones the other
   scheduled jobs use. They should already be there.
7. **Deploy the function.** Staging deploys on a push. For production, run the
   "Deploy edge functions" workflow with `send-accreditation-email`.

## Test mode

Test mode never writes to a supplier: every email goes to the test address, with `[Test]`
before the subject. A test email still holds the supplier's real private link, so only use
an inbox you trust. An email sent in test mode counts as sent and is not sent again when
you switch to live.

## Before switching to live

Turning the sender on sends everything still waiting from the last 7 days; older rows are
marked `skipped` and never sent. Look at the queue first, in the Supabase SQL editor:

```sql
select kind, status, count(*), min(created_at) from accreditation_emails group by 1, 2;
```

## When an email does not arrive

The same table shows each email's `status`, `attempts`, `sent_to` and `last_error`. A failed
send is tried five times over about five and a half hours, then marked `failed`. To try it
again after fixing the cause (a row older than 7 days will be skipped, so use Resend on the
application instead):

```sql
update accreditation_emails set status = 'queued', attempts = 0, next_attempt_at = now()
 where status = 'failed';
```
