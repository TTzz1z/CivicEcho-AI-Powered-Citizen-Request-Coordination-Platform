export const initiativeStageLabels = {
  draft: '待启动',
  active: '实施中',
  observing: '观察中',
  review_due: '到期复查',
  closed: '已结项',
} as const

export type InitiativeStage = keyof typeof initiativeStageLabels
export type InitiativeCounts = Record<InitiativeStage, number>

export function readInitiativeStage(value: string | null): InitiativeStage | undefined {
  return value && Object.hasOwn(initiativeStageLabels, value) ? value as InitiativeStage : undefined
}
