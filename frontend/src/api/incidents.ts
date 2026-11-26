import { api } from './client'
import type { ApiSuccess } from '../types'
export interface Incident {
  id: string
  title: string
  location: string
  category_id: number
  occurred_at: string
  status: 'awaiting_dispatch' | 'processing' | 'awaiting_review' | 'resolved'
  round_number: number
  version: number
  recurrence_of_id: string | null
  result_version?: number | null
}
export interface IncidentTask {
  id: string
  number: string
  type: string
  department_id: number
  assignee_user_id: number | null
  instructions: string
  status: string
  version: number
  result_summary: string | null
  result_measures: string | null
  public_content: string | null
  return_reason: string | null
  due_at: string | null
}
export interface IncidentDetail extends Incident {
  tasks: IncidentTask[]
  result: { version: number; public_facts: string } | null
  result_history?: { version: number; round: number; public_facts: string; confirmed_at: string }[]
  ticket_ids?: string[]
}
export interface IncidentCandidate extends Incident {
  matches: string[]
  advisory_only: true
}
export const incidentKeys = {
  all: ['incidents'] as const,
  detail: (id: string) => ['incidents', 'detail', id] as const,
  candidates: (id: string) => ['incidents', 'candidates', id] as const,
}
export async function listIncidents(page = 1) {
  return (
    await api.get<ApiSuccess<{ items: Incident[]; total: number; page: number; page_size: number }>>(
      '/incidents',
      { params: { page, page_size: 20 } },
    )
  ).data.data
}
export async function getIncident(id: string) {
  return (await api.get<ApiSuccess<IncidentDetail>>(`/incidents/${encodeURIComponent(id)}`)).data.data
}
export async function incidentCandidates(ticketId: string) {
  return (
    await api.get<ApiSuccess<IncidentCandidate[]>>('/incidents/candidates', {
      params: { ticket_id: ticketId },
    })
  ).data.data
}
export async function createIncident(payload: {
  idempotency_key: string
  title: string
  location: string
  category_id: number
  occurred_at: string
  recurrence_of_id?: string
}) {
  return (await api.post<ApiSuccess<Incident>>('/incidents', payload)).data.data
}
export async function linkIncident(
  id: string,
  payload: {
    version: number
    ticket_version: number
    ticket_id: string
    reason: string
    transfer_independent?: boolean
  },
  unlink = false,
) {
  return (
    await api.post<ApiSuccess<{ incident: Incident; ticket_id: string; ticket_version: number }>>(
      `/incidents/${id}/${unlink ? 'unlink' : 'link'}`,
      payload,
    )
  ).data.data
}
export async function dispatchIncident(
  id: string,
  payload: {
    idempotency_key: string
    version: number
    primary_department_id: number
    support_department_ids: number[]
    instructions: string
    replace_task_id?: string
  },
) {
  return (await api.post<ApiSuccess<Incident>>(`/incidents/${id}/dispatch`, payload)).data.data
}
export async function incidentTaskAction(
  id: string,
  taskId: string,
  action: 'submit' | 'return',
  payload: {
    version: number
    remark: string
    result_summary?: string
    result_measures?: string
    result_outcome?: string
    public_content?: string
    internal_note?: string
  },
) {
  return (await api.post<ApiSuccess<unknown>>(`/incidents/${id}/tasks/${taskId}/${action}`, payload)).data
    .data
}
export async function confirmIncident(
  id: string,
  payload: { version: number; remark: string; public_facts: string },
) {
  return (await api.post<ApiSuccess<Incident>>(`/incidents/${id}/confirm`, payload)).data.data
}
export async function reopenIncident(id: string, payload: { version: number; remark: string }) {
  return (await api.post<ApiSuccess<Incident>>(`/incidents/${id}/reopen`, payload)).data.data
}
export async function prepareIncidentReply(
  id: string,
  ticketId: string,
  payload: {
    ticket_version: number
    result_version: number
    verification_department_id?: number
    verification_reason?: string
  },
) {
  return (await api.post<ApiSuccess<unknown>>(`/incidents/${id}/tickets/${ticketId}/prepare-reply`, payload))
    .data.data
}
