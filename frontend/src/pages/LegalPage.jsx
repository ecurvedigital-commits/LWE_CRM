import { Link } from "react-router-dom";
import { BrandLockup } from "../components/Brand";

// Public legal pages linked from the Meta app settings (Privacy Policy, Terms of Service, data deletion).
// Review the wording with the business before relying on it; update CONTACT and UPDATED when it changes.
const BUSINESS = "LWE PatientCare";
const CONTACT = "contact@lwepatientcare.in";
const WEBSITE = "https://lwepatientcare.in";
const UPDATED = "7 December 2026";

const Mail = () => <a className="font-medium text-indigo-600 hover:underline" href={`mailto:${CONTACT}`}>{CONTACT}</a>;

const DOCS = {
  privacy: {
    title: "Privacy Policy",
    sections: [
      ["Who we are", <>This CRM is operated by {BUSINESS} (<a className="text-indigo-600 hover:underline" href={WEBSITE}>{WEBSITE.replace("https://", "")}</a>), a medical tourism facilitator in India. We use it to answer enquiries from patients and their families and to coordinate treatment, travel and hospital arrangements.</>],
      ["Information we collect", <>When you contact us through Facebook Messenger, Instagram, WhatsApp, email, phone or our forms, we receive the details you share: your name, profile name and ID on that platform, phone number, email address, the content of your messages and attachments, and any medical or travel information you choose to send. We also keep records of our replies and of calls and follow-ups.</>],
      ["How we use it", <>We use your information only to respond to you, provide the services you ask about (hospital and doctor options, cost estimates, visas, travel and stay), schedule follow-ups, and keep accurate records. We do not sell your information and do not use your messages for advertising profiles.</>],
      ["Sharing", <>We share information only as needed to arrange your care: with the hospitals and doctors you consider, and with travel or visa partners you ask us to involve. Our service providers (cloud hosting, database and messaging platforms such as Meta) process data on our behalf under their terms. We may disclose information when required by law.</>],
      ["Data from Meta platforms", <>Messages from Facebook and Instagram reach this CRM through Meta's official APIs, using the permissions you can see in Meta's login screens. We use this data only to read and reply to conversations with our business account, in line with Meta's Platform Terms.</>],
      ["Storage and security", <>Data is stored on secured cloud servers. Access is limited to authorised staff with individual accounts; connection credentials are encrypted. We keep information for as long as needed for your enquiry or treatment and for our legal and accounting obligations, then delete or anonymise it.</>],
      ["Your rights", <>You can ask to see, correct or delete the information we hold about you, or withdraw consent to further contact, as provided under India's Digital Personal Data Protection Act, 2023 and other applicable law. See <Link className="text-indigo-600 hover:underline" to="/data-deletion">Data deletion</Link> or write to <Mail />.</>],
      ["Changes", <>We may update this policy. The date at the top shows the latest version.</>],
      ["Contact", <>Questions about privacy: <Mail />.</>],
    ],
  },
  terms: {
    title: "Terms of Service",
    sections: [
      ["About this service", <>This CRM is an internal tool of {BUSINESS} for handling patient enquiries across messaging channels. By messaging us on Facebook, Instagram, WhatsApp or other channels connected to it, you agree to these terms and to our <Link className="text-indigo-600 hover:underline" to="/privacy">Privacy Policy</Link>.</>],
      ["Not medical advice", <>Information we send is for planning and coordination. It is not a diagnosis or medical advice. Treatment decisions are made by you with the treating doctors and hospitals.</>],
      ["Your messages", <>Please share accurate information. Do not send content that is unlawful or that belongs to someone else without permission. You can stop messaging us at any time.</>],
      ["Estimates and third parties", <>Costs and timelines we share are estimates from hospitals and partners and can change. Hospitals, doctors, airlines and other providers are independent and responsible for their own services.</>],
      ["Staff access", <>Only authorised {BUSINESS} staff may sign in to the CRM. Accounts must not be shared, and staff must keep patient information confidential.</>],
      ["Liability", <>To the extent permitted by law, {BUSINESS} is not liable for indirect losses arising from use of this service or from the services of third-party providers.</>],
      ["Governing law", <>These terms are governed by the laws of India, with courts at New Delhi having jurisdiction.</>],
      ["Contact", <><Mail /></>],
    ],
  },
  deletion: {
    title: "Data Deletion Instructions",
    sections: [
      ["Request deletion of your data", <>You can ask {BUSINESS} to delete the information we hold about you, including conversations received from Facebook Messenger, Instagram and WhatsApp.</>],
      ["How to ask", <><ol className="list-decimal space-y-1 pl-5">
        <li>Email <Mail /> with the subject “Data deletion request”, or send the same message to our Facebook Page or Instagram account.</li>
        <li>Include your name and the phone number, email, or Facebook/Instagram profile you used to contact us, so we can find your records.</li>
        <li>We confirm the request and delete your data within 30 days, and reply when it is done.</li>
      </ol></>],
      ["What we may keep", <>We may keep limited records where the law requires it (for example invoices and payment records), only for as long as required.</>],
      ["Removing the app's access on Facebook", <>Facebook users can also remove this app's access at any time from Facebook <b>Settings &amp; privacy → Settings → Apps and websites</b>.</>],
    ],
  },
};

export default function LegalPage({ doc }) {
  const d = DOCS[doc];
  return (
    <div className="min-h-screen bg-slate-50 px-4 py-10">
      <div className="mx-auto max-w-3xl space-y-6">
        <BrandLockup />
        <article className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          <h1 className="text-2xl font-bold text-slate-900">{d.title}</h1>
          <p className="mt-1 text-sm text-slate-500">{BUSINESS} · Last updated {UPDATED}</p>
          <div className="mt-6 space-y-5 text-sm leading-relaxed text-slate-700">
            {d.sections.map(([heading, body]) => (
              <section key={heading}>
                <h2 className="mb-1 text-base font-semibold text-slate-900">{heading}</h2>
                <div>{body}</div>
              </section>
            ))}
          </div>
        </article>
        <nav className="flex flex-wrap gap-4 text-sm text-slate-500">
          <Link className="hover:text-indigo-600" to="/privacy">Privacy Policy</Link>
          <Link className="hover:text-indigo-600" to="/terms">Terms of Service</Link>
          <Link className="hover:text-indigo-600" to="/data-deletion">Data deletion</Link>
        </nav>
      </div>
    </div>
  );
}
