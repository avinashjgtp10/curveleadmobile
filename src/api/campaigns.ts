import { apiClient } from "./client";

export type CampaignSource = "meta_ads" | "google_ads" | "instagram" | "whatsapp" | "organic" | "referral" | "other";
export type CampaignStatus = "draft" | "active" | "paused" | "completed";
export type CampaignVerdict = "high_quality" | "high_volume_low_quality" | "underperforming" | "average" | "too_early" | "no_leads";

export interface Campaign {
  id: string;
  name: string;
  source: CampaignSource;
  status: CampaignStatus;
  budget?: number;
  actual_spend?: number;
  start_date?: string;
  end_date?: string;
  is_priority?: boolean;
  meta_campaign_id?: string;
  impressions?: number;
  clicks?: number;
  total_leads?: number;
  won_leads?: number;
  lost_leads?: number;
  cpl?: number;
  verdict?: CampaignVerdict;
  verdict_label?: string;
  verdict_reason?: string;
}

export interface CampaignAd {
  id: string;
  name?: string;
  meta_ad_id?: string;
  spend?: number;
  impressions?: number;
  clicks?: number;
  total_leads?: number;
  cpl?: number;
}

export interface CampaignLead {
  id: string;
  name: string;
  phone: string;
  stage?: string;
  lead_score?: "hot" | "warm" | "cold";
  created_at?: string;
}

export type CampaignPeriod = "today" | "this_week" | "this_month" | "last_month" | "this_year";

export interface CampaignMetrics {
  total_leads: number;
  won: number;
  conversion_rate: number;
  active_campaigns: number;
}

export interface CampaignsPage {
  campaigns: Campaign[];
  metrics: CampaignMetrics;
  total: number;
}

// `fresh` (pull to refresh) skips the shared 15-second answer so the person gets the server's current data.
export async function fetchCampaignsPage(params: { period?: CampaignPeriod; page?: number; limit?: number }, options: { fresh?: boolean } = {}) {
  const { data } = await apiClient.get("/campaigns", { params, ...(options.fresh ? { fresh: true } : {}) });
  const metrics = data.metrics || {};
  return {
    campaigns: (data.campaigns || []) as Campaign[],
    metrics: {
      total_leads: Number(metrics.total_leads) || 0,
      won: Number(metrics.won) || 0,
      conversion_rate: Number(metrics.conversion_rate) || 0,
      active_campaigns: Number(metrics.active_campaigns) || 0,
    },
    total: Number(data.total) || (data.campaigns || []).length,
  } as CampaignsPage;
}

export async function fetchCampaigns() {
  return (await fetchCampaignsPage({})).campaigns;
}

export interface CampaignDetail {
  campaign: Campaign;
  recentLeads: CampaignLead[];
}

export async function fetchCampaign(id: string, params?: { stage?: string; lead_score?: string; search?: string }, options: { fresh?: boolean } = {}) {
  const { data } = await apiClient.get<CampaignDetail>(`/campaigns/${id}`, { params, ...(options.fresh ? { fresh: true } : {}) });
  return data;
}

export async function fetchCampaignAds(id: string) {
  const { data } = await apiClient.get<{ ads: CampaignAd[] }>(`/campaigns/${id}/ads`);
  return data.ads || [];
}

export interface SaveCampaignInput {
  name: string;
  source: CampaignSource;
  // null clears the value on an existing campaign; leaving a field out keeps what is saved.
  budget?: string | null;
  start_date?: string;
  end_date?: string | null;
  status?: CampaignStatus;
  is_priority: boolean;
}

export async function createCampaign(input: SaveCampaignInput) {
  const { data } = await apiClient.post<{ campaign: Campaign }>("/campaigns", input);
  return data.campaign;
}

export async function updateCampaign(id: string, input: SaveCampaignInput) {
  const { data } = await apiClient.put<{ campaign: Campaign }>(`/campaigns/${id}`, input);
  return data.campaign;
}

export async function deleteCampaign(id: string) {
  await apiClient.delete(`/campaigns/${id}`);
}
