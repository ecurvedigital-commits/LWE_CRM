export interface CheckedLead {
  genuine: boolean;
  score: number;
  reasons: string[];
  warnings: string[];
  lead: {
    fullName: string;
    email?: string;
    phone?: string;
    country?: string;
    city?: string;
    treatment?: string;
    message?: string;
    pageUrl?: string;
    utmCampaign?: string;
    notes: string;
    externalId: string;
  };
}

export function checkLead(body: unknown, now?: number): CheckedLead;
