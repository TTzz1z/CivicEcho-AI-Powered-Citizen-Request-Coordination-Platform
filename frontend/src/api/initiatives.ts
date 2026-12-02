import { api } from './client'
import type { ApiSuccess } from '../types'
import type { InitiativeStage } from '../utils/initiativeStage'
export interface InitiativeStats {
  start: string
  end: string
  incidents: number
  recurrences: number
  reports: number
}
export interface InitiativeRound {
  number: number
  implemented_at: string
  measures: string
  conclusion: string | null
  reviewed_at: string | null
  snapshot_available: boolean
  baseline?: InitiativeStats
  follow_up?: InitiativeStats
}
export interface Initiative {
  id: string
  title: string
  category_id: number
  category_name?: string | null
  department_name?: string | null
  owner_name?: string | null
  place_key: string
  department_id: number
  owner_user_id: number
  status: 'draft' | 'active' | 'awaiting_review' | 'closed'
  stage?: InitiativeStage
  version: number
  baseline_start: string
  baseline_end: string
  implemented_at: string | null
  review_due_at: string
  measures: string | null
  conclusion: string | null
  review_snapshot: {
    baseline: InitiativeStats
    follow_up: InitiativeStats
    observed_at: string
    metric_version: string
  } | null
  metric_version: string
  rounds?: InitiativeRound[]
  legacy_history?: boolean
  legacy_review?: { conclusion: string | null; snapshot: { baseline: InitiativeStats; follow_up: InitiativeStats; observed_at: string } | null }
  aggregate_policy?: 'all_matching_incidents' | 'authorized_department_incidents'
  baseline?: InitiativeStats
  follow_up?: InitiativeStats | null
}
export interface InitiativeIncident {
  id: string
  title: string
  occurred_at: string
  recurrence_of_id: string | null
  is_recurrence?: boolean
}
export interface Page<T> {
  items: T[]
  page: number
  page_size: number
  total: number
}
export interface InitiativeCreate {
  title: string
  location: string
  category_id: number
  department_id: number
  owner_user_id: number
  baseline_start: string
  baseline_end: string
  review_due_at: string
}
export type InitiativeWindow = 'baseline' | 'follow_up' | 'linked'
export async function listInitiatives(page = 1, stage?: InitiativeStage) {
  return (await api.get<ApiSuccess<Page<Initiative>>>('/initiatives', { params: { page, page_size: 20, stage } }))
    .data.data
}
export async function getInitiative(id: string) {
  return (await api.get<ApiSuccess<Initiative>>(`/initiatives/${id}`)).data.data
}
export async function getInitiativeIncidents(id: string, window: InitiativeWindow, page = 1, roundNumber?: number) {
  return (
    await api.get<ApiSuccess<Page<InitiativeIncident>>>(`/initiatives/${id}/incidents`, {
      params: { window, page, page_size: 10, round_number: roundNumber },
    })
  ).data.data
}
export async function createInitiative(data: InitiativeCreate) {
  return (await api.post<ApiSuccess<Initiative>>('/initiatives', data)).data.data
}
export async function initiativeAction(
  id: string,
  action: 'link' | 'start' | 'implement' | 'review',
  data: {
    version: number
    remark: string
    incident_id?: string
    measures?: string
    conclusion?: string
    continue_work?: boolean
  },
) {
  return (await api.post<ApiSuccess<Initiative>>(`/initiatives/${id}/${action}`, data)).data.data
}

export async function getGovernanceShowcase() {
  return (await api.get<ApiSuccess<{ id: string; title: string } | null>>('/initiatives/showcase')).data.data
}
export async function getPostClosureCheck(id: string, page = 1) {
  return (await api.get<ApiSuccess<Page<InitiativeIncident> & { stats: InitiativeStats; checked_at: string }>>(
    `/initiatives/${id}/post-closure-check`, { params: { page, page_size: 10 } },
  )).data.data
}
