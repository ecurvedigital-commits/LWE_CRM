# n8n: only genuine website leads

Website and landing-page forms send each enquiry to **n8n** first. n8n checks it and passes only genuine leads on to LWE CRM. Spam, bots and test entries never reach the CRM, so they never get a welcome message or a task.

```
Website form ──► n8n "Website form" ──► Check lead ──► Genuine? ──yes──► LWE CRM /api/webhooks/website ──► new lead + instant reply
                                                              └──no───► "Spam – not sent" (kept in n8n's execution list)
```

WhatsApp, Instagram, Facebook Messenger and Lead Ads keep going straight from Meta to the CRM. They are messages from real accounts. Putting n8n in between would only add delay and one more thing that can fail. Gmail is unchanged too: the CRM's own filter already moves newsletters, notifications and automated mail out of the way.

## What n8n rejects

| Check | Rejected when |
| --- | --- |
| Hidden anti-bot field | The hidden `_gotcha` field is filled in. People never see it, but bots fill in every field. |
| Too fast | The form was sent less than 3 seconds after the page opened (`formStartedAt`). |
| No contact | There is no valid phone number and no valid email. |
| Fake phone | Wrong length (under 8 or over 15 digits), one repeated digit (9999999999), or a counting sequence (1234567890). If the email is valid, the lead is kept and only the bad number is dropped. |
| Throw-away email | Mailinator, Yopmail, 10minutemail and similar. |
| Test entries | The name is "test", "asdf", "demo"…, or the message is "test". |
| Spam | Two or more spam points. Each web link counts 1 (two links count 2). Each spam phrase also counts 1: SEO, backlinks, guest post, web design services, crypto, casino and similar. |

Patients write from many countries, in any language or script, and often send only one line. None of that is a reason to reject a lead. One link is allowed too, for example a patient sharing a Google Drive report.

The same person sending the same form twice on one day becomes **one** lead. n8n gives the lead a fixed `externalId`, and the CRM ignores repeats. If your form plugin sends its own submission id (`submissionId`, `entryId` or `id`), that id is used instead.

The checks live in [`integrations/n8n/lead-filter.js`](../integrations/n8n/lead-filter.js) and are tested in `backend/tests/n8n-lead-filter.test.ts`. After editing that file, run `node integrations/n8n/build-workflow.mjs` and import the workflow again.

## Setup

### 1. CRM: set the webhook secret (once)

On the VPS:

```bash
cd /var/www/lwe-crm/backend
grep -q "^WEBSITE_WEBHOOK_SECRET=." .env && echo "already set" || echo "WEBSITE_WEBHOOK_SECRET=$(openssl rand -hex 32)" >> .env
pm2 restart lwe-crm --update-env
grep "^WEBSITE_WEBHOOK_SECRET=" .env      # copy this value for step 3; do not share it
```

### 2. n8n: have it running

You can use n8n Cloud or an n8n you already run. If you have neither, it can run on the same VPS:

```bash
npm install -g n8n
N8N_PATH=/n8n/ WEBHOOK_URL=https://YOUR-CRM-DOMAIN/n8n/ N8N_PROXY_HOPS=1 GENERIC_TIMEZONE=Asia/Kolkata \
  pm2 start n8n --name n8n
pm2 save
```

Then add this to the CRM's nginx `server { … }` block, and run `nginx -t && systemctl reload nginx`:

n8n serves its editor under `/n8n/` but listens for webhooks at `/webhook/` without the prefix, so the two webhook blocks strip it. Put them before `location /n8n/`.

```nginx
location /n8n/webhook/ {
  proxy_pass http://127.0.0.1:5678/webhook/;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
}

location /n8n/webhook-test/ {
  proxy_pass http://127.0.0.1:5678/webhook-test/;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
}

location /n8n/ {
  proxy_pass http://127.0.0.1:5678;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
}
```

Open `https://YOUR-CRM-DOMAIN/n8n/` and create the n8n owner account.

### 3. n8n: import the workflow

1. In n8n, go to **Workflows › Import from file** and choose [`integrations/n8n/lwe-genuine-leads.workflow.json`](../integrations/n8n/lwe-genuine-leads.workflow.json).
2. Open **Send to LWE CRM**:
   - **URL:** replace `YOUR-CRM-DOMAIN` with your CRM address. If n8n runs on the same VPS, `http://127.0.0.1:4000/api/webhooks/website` works and is faster.
   - **Credential:** create a new **Header Auth** credential. Name: `x-webhook-secret`. Value: the secret from step 1.
3. Click **Save**, then turn the workflow **Active**.
4. Open **Website form** and copy the **Production URL**, for example `https://YOUR-CRM-DOMAIN/n8n/webhook/lwe-lead`.

### 4. Website: send the form to n8n

Point the form at the Production URL. Add the hidden anti-bot field and the start time. For a plain HTML form:

```html
<form id="enquiry">
  <input name="name" required placeholder="Full name">
  <input name="phone" placeholder="WhatsApp number with country code">
  <input name="email" type="email" placeholder="Email">
  <input name="country" placeholder="Country">
  <input name="treatment" placeholder="Treatment">
  <textarea name="message" placeholder="Tell us about the patient"></textarea>
  <!-- anti-bot: hidden from people, bots fill it in -->
  <input name="_gotcha" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">
  <button>Send enquiry</button>
</form>
<script>
  const started = Date.now();
  document.getElementById("enquiry").addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target));
    await fetch("https://YOUR-CRM-DOMAIN/n8n/webhook/lwe-lead", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...data, formStartedAt: started, pageUrl: location.href, utmCampaign: new URLSearchParams(location.search).get("utm_campaign") || undefined }),
    });
    e.target.reset();
    alert("Thank you. Our patient care team will contact you shortly.");
  });
</script>
```

WordPress (Contact Form 7, WPForms, Elementor) and other form builders can usually send a webhook. Use the same URL. n8n understands their field names too (`your-name`, `your-email`, `first_name`, `mobile`, `comments`…).

**Only one path per form.** If the form also emails the Gmail inbox connected to the CRM, that email is read as a lead too and skips n8n. Copies that arrive within 10 minutes join the same lead, but spam that n8n rejects would still come in by email. Turn off that email, or send it to a different inbox.

### Google Ads lead forms

Leads from Google-hosted lead forms can go straight to the CRM:

1. In the CRM, open **Settings › Channels › Website & Google Ads** and press **Create key** under Google Ads. (Or set `GOOGLE_ADS_WEBHOOK_KEY` in the backend `.env`.)
2. In Google Ads, open the lead form › **Export leads › Webhook integration**. Webhook URL: `https://YOUR-CRM-DOMAIN/api/webhooks/google-ads`. Key: the value from step 1.
3. Press **Send test data**. The CRM accepts it but creates no lead, because it is marked as a test.

Visitors who click a Google ad and fill in the website form are filed under **Google Ads** when the page URL (`pageUrl`) or the form email contains `gclid` or the paid-search `utm_` tags.

### 5. Test it

```bash
# Genuine: shows up in CRM › Leads within seconds, without a refresh, and gets the instant reply
curl -s -X POST https://YOUR-CRM-DOMAIN/n8n/webhook/lwe-lead -H "Content-Type: application/json" \
  -d '{"name":"n8n Test Patient","phone":"+91 98765 43219","message":"Knee replacement enquiry","formStartedAt":0}'

# Spam: appears in n8n's Executions on the "Spam – not sent" branch, not in the CRM
curl -s -X POST https://YOUR-CRM-DOMAIN/n8n/webhook/lwe-lead -H "Content-Type: application/json" \
  -d '{"name":"test","email":"x@mailinator.com","message":"SEO backlinks http://a.com http://b.com"}'
```

Delete the test lead from the CRM afterwards. While **dry run** is on (Settings › AI Assistant), the instant reply is only written to the activity log and is not sent.

## Troubleshooting

| You see | Fix |
| --- | --- |
| n8n: `401 Invalid website webhook secret` | The Header Auth value doesn't match `WEBSITE_WEBHOOK_SECRET` in the CRM `.env`, or the credential name isn't `x-webhook-secret`. |
| n8n: `503 Website webhook not configured` | `WEBSITE_WEBHOOK_SECRET` is not set. Do step 1, then `pm2 restart lwe-crm --update-env`. |
| n8n: `400 … must include name/fullName …` | The form sends no name and no contact details. Check its field names. |
| Website: browser error about CORS | The Webhook node allows every origin. Check that the URL is the **Production** URL and the workflow is **Active**. |
| A genuine lead was marked spam | Open the execution in n8n: `reasons` says why. Adjust `lead-filter.js`, rebuild and re-import. |
