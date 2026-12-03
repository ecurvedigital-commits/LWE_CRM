import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { CheckCircle2, AlertCircle, Info, X } from "lucide-react";

const ToastContext = createContext(null);
let id = 0;

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const dismiss = useCallback((tid) => setToasts((t) => t.filter((x) => x.id !== tid)), []);
  const push = useCallback((type, message, title) => {
    const tid = ++id;
    setToasts((t) => [...t.slice(-3), { id: tid, type, message, title }]);
    setTimeout(() => dismiss(tid), type === "error" ? 6500 : 4000);
  }, [dismiss]);
  const toast = useMemo(() => ({
    success: (m, t) => push("success", m, t),
    error: (m, t) => push("error", typeof m === "string" ? m : m?.message ?? "Something went wrong", t),
    info: (m, t) => push("info", m, t),
  }), [push]);

  const icon = { success: <CheckCircle2 className="h-5 w-5 text-emerald-500" />, error: <AlertCircle className="h-5 w-5 text-rose-500" />, info: <Info className="h-5 w-5 text-indigo-500" /> };
  return (
    <ToastContext.Provider value={toast}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-[calc(100%-2rem)] max-w-sm flex-col gap-2" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="pointer-events-auto flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-lg shadow-slate-900/5 animate-[toast-in_.18s_ease-out]">
            {icon[t.type]}
            <div className="min-w-0 flex-1">
              {t.title && <p className="text-sm font-semibold text-slate-900">{t.title}</p>}
              <p className="text-sm text-slate-600">{t.message}</p>
            </div>
            <button onClick={() => dismiss(t.id)} className="text-slate-400 hover:text-slate-600" aria-label="Dismiss"><X className="h-4 w-4" /></button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
export const useToast = () => useContext(ToastContext);
