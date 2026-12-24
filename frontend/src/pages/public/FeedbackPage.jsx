import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Star } from "lucide-react";
import { BrandLockup } from "../../components/Brand";
import { Button, cx, Spinner, Textarea } from "../../components/ui";
import { api } from "../../services/api";

const LABELS = ["", "Very poor", "Poor", "Okay", "Good", "Excellent"];

/** Patient feedback after the visit: 1–5 stars and an optional comment. No login; one answer per link. */
export default function FeedbackPage() {
  const { token } = useParams();
  const [state, setState] = useState({ loading: true, info: null, error: null });
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(null);
  const [sendError, setSendError] = useState(null);

  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    document.title = "Your feedback";
    api.get(`/public/feedback/${encodeURIComponent(token)}`).then((info) => setState({ loading: false, info, error: null })).catch((error) => setState({ loading: false, info: null, error }));
    return () => meta.remove();
  }, [token]);

  const submit = async () => {
    setSending(true);
    setSendError(null);
    try {
      await api.post(`/public/feedback/${encodeURIComponent(token)}`, { rating, ...(comment.trim() ? { comment: comment.trim() } : {}) });
      setSent(rating);
    } catch (e) {
      if (e.status === 409) setSent(rating);
      else setSendError(e.message);
    } finally { setSending(false); }
  };

  const info = state.info;
  const done = sent ?? (info?.submitted ? info.rating ?? 5 : null);
  const shown = hover || rating;
  return (
    <div className="min-h-screen bg-slate-50 px-4 py-8">
      <div className="mx-auto max-w-lg">
        <div className="mb-6"><BrandLockup /></div>
        {state.loading && <div className="flex justify-center py-24"><Spinner className="h-7 w-7" /></div>}
        {state.error && (
          <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
            <p className="text-lg font-bold text-slate-900">This link is not available</p>
            <p className="mt-1 text-sm text-slate-600">It may have expired. Thank you for thinking of us – you can always reply to our message instead.</p>
          </div>
        )}
        {info && (
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            {done ? (
              <div className="text-center">
                <p className="text-2xl font-extrabold text-slate-900">Thank you{info.firstName ? `, ${info.firstName}` : ""}!</p>
                <p className="mt-2 text-slate-600">
                  {done >= 4 ? "We are so glad your experience went well. Your feedback helps other patients and our team." : "We are sorry it was not what you expected. A senior member of our team will contact you shortly."}
                </p>
              </div>
            ) : (
              <>
                <h1 className="text-2xl font-extrabold text-slate-900">How was your experience{info.firstName ? `, ${info.firstName}` : ""}?</h1>
                <p className="mt-1 text-slate-600">Please rate the care and support you received from LWE{info.hospital ? ` during your visit to ${info.hospital}` : ""}.</p>
                <div className="mt-6 flex justify-center gap-2" role="radiogroup" aria-label="Rating" onMouseLeave={() => setHover(0)}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button key={n} type="button" role="radio" aria-checked={rating === n} aria-label={`${n} star${n > 1 ? "s" : ""}: ${LABELS[n]}`}
                      onClick={() => setRating(n)} onMouseEnter={() => setHover(n)} className="rounded-lg p-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
                      <Star className={cx("h-10 w-10 transition", n <= shown ? "fill-amber-400 text-amber-400" : "text-slate-300")} />
                    </button>
                  ))}
                </div>
                <p className="mt-2 h-5 text-center text-sm font-semibold text-slate-600">{LABELS[shown]}</p>
                <label className="mt-4 block text-sm font-semibold text-slate-700" htmlFor="fb-comment">Anything you would like to tell us? (optional)</label>
                <Textarea id="fb-comment" rows={4} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} className="mt-1" />
                <p className="mt-2 text-xs text-slate-400">Please do not share medical questions here. For any health concern, contact your doctor; in an emergency, your local emergency services.</p>
                {sendError && <p className="mt-2 text-sm text-rose-600">{sendError}</p>}
                <Button variant="solid" className="mt-4 w-full" disabled={!rating} loading={sending} onClick={submit}>Send feedback</Button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
