import { Globe, Mail, Phone, Users, UserPlus, MoreHorizontal } from "lucide-react";

/** Brand-coloured channel glyphs (simple shapes, no third-party logos embedded). */
export function ChannelIcon({ channel, className = "h-4 w-4" }) {
  switch (channel) {
    case "WHATSAPP":
      return (
        <svg className={className} viewBox="0 0 24 24" fill="#22C55E" aria-label="WhatsApp">
          <path d="M12 2a10 10 0 00-8.66 15l-1 4.1 4.22-1.11A10 10 0 1012 2zm5.2 14.1c-.22.62-1.25 1.12-1.72 1.19-.47.07-1.07.1-1.73-.12-.4-.13-.92-.3-1.58-.58-2.78-1.2-4.59-4-4.73-4.19-.14-.19-1.13-1.5-1.13-2.87 0-1.36.72-2.03.97-2.31.25-.28.55-.35.73-.35h.53c.17 0 .4-.06.63.48.23.55.79 1.92.86 2.06.07.14.12.31.02.5-.09.19-.14.31-.28.48-.14.17-.3.38-.43.51-.14.14-.29.29-.12.57.17.28.76 1.25 1.63 2.03 1.12.99 2.06 1.31 2.35 1.45.29.14.46.12.63-.07.17-.19.72-.84.91-1.13.19-.29.38-.24.64-.14.26.1 1.64.77 1.92.91.29.14.48.21.55.33.07.12.07.69-.15 1.31z" />
        </svg>
      );
    case "INSTAGRAM":
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-label="Instagram">
          <defs><linearGradient id="ig-g" x1="2" y1="22" x2="22" y2="2" gradientUnits="userSpaceOnUse"><stop stopColor="#F58529" /><stop offset=".5" stopColor="#DD2A7B" /><stop offset="1" stopColor="#8134AF" /></linearGradient></defs>
          <rect x="3" y="3" width="18" height="18" rx="5" stroke="url(#ig-g)" strokeWidth="2.1" />
          <circle cx="12" cy="12" r="4" stroke="url(#ig-g)" strokeWidth="2.1" />
          <circle cx="17.5" cy="6.5" r="1.2" fill="url(#ig-g)" />
        </svg>
      );
    case "FACEBOOK":
      return (
        <svg className={className} viewBox="0 0 24 24" fill="#1877F2" aria-label="Facebook">
          <path d="M22 12a10 10 0 10-11.56 9.88v-7H8v-2.88h2.44V9.85c0-2.42 1.44-3.75 3.64-3.75 1.05 0 2.16.19 2.16.19v2.37h-1.22c-1.2 0-1.57.74-1.57 1.5v1.84H16.3L15.88 15h-2.33v7A10 10 0 0022 12z" />
        </svg>
      );
    case "GMAIL":
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-label="Gmail">
          <path d="M4 6L12 12L20 6" stroke="#EA4335" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M4 6V18C4 18.55 4.45 19 5 19H7V10.5L12 14.25L17 10.5V19H19C19.55 19 20 18.55 20 18V6" stroke="#4285F4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "PHONE": return <Phone className={className} color="#8B5CF6" aria-label="Phone" />;
    case "WEBSITE": return <Globe className={className} color="#0EA5E9" aria-label="Website" />;
    case "REFERRAL": return <Users className={className} color="#F59E0B" aria-label="Referral" />;
    case "WALK_IN": return <UserPlus className={className} color="#64748B" aria-label="Walk-in" />;
    case "EMAIL": return <Mail className={className} />;
    default: return <MoreHorizontal className={className} color="#94A3B8" />;
  }
}
