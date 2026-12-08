import { aftercareKeys } from '../api/aftercare'
import { Alert, App, Button, Card, Collapse, Descriptions, Divider, Dropdown, Form, Input, Modal, Radio, Select, Space, Switch, Typography } from 'antd'
import { BellOutlined, CheckOutlined, ClockCircleOutlined, CloseOutlined, EditOutlined, PrinterOutlined, SendOutlined } from '@ant-design/icons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import dayjs from 'dayjs'
import { useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { attachmentKeys, listAttachments } from '../api/attachments'
import { CitizenTicketJourney } from '../components/CitizenTicketJourney'
import {
  acceptTicket, assignTicket, closeTicket, getTicket, pauseTicketSla, rejectTicket, remindTicket,
  requestTicketSupplement, resumeTicketSla, submitTicketFeedback, submitTicketSupplement, ticketAction, ticketKeys, updateContact,
} from '../api/tickets'
import { listCategories, listDepartmentStaff, listDepartments } from '../api/admin'
import { ApiError } from '../api/client'
import { useAuth } from '../auth/AuthContext'
import { ErrorState } from '../components/ErrorState'
import { PageHeader } from '../components/PageHeader'
import { TicketStatusTag } from '../components/TicketStatusTag'
import { AttachmentPanel } from '../components/AttachmentPanel'
import { WorkOrderPanel } from '../components/WorkOrderPanel'
import { TicketIncidentPanel } from '../components/TicketIncidentPanel'
import { AiCaseAssistant } from '../components/AiCaseAssistant'
import { TicketLifecycle } from '../components/TicketLifecycle'
import { WorkspaceLoading } from '../components/WorkspaceState'
import type { FeedbackRating, Priority } from '../types'
import { closureTypeLabel } from '../utils/closureType'
import '../styles/citizen-polish.css'

type Action = 'accept'|'reject'|'assign'|'process'|'note'|'close'|'contact'|'feedback'|'pause_sla'|'resume_sla'|'remind'|'request_supplement'|'submit_supplement'
type ActionFormValues = {
  remark?:string; department_id?:number; assigned_user_id?:number; contact?:string;
  resolution_summary?:string; resolution_measures?:string; resolution_outcome?:string;
  public_reply?:string; internal_note?:string; reason_code?:string; rejection_detail?:string;
  suggested_channel?:string; needs_supplement?:boolean; override_reason?:string;
  rating?:FeedbackRating; comment?:string;
  category_id?:number; priority?:Priority; reason?:string;
  supplement_reason?:string; supplement_content?:string;
}

const labels:Record<Action,string> = {
  accept:'受理工单', reject:'不予受理', assign:'派发部门', process:'开始处理',
  note:'添加内部处理记录', close:'管理员代办结',
  contact:'修改联系方式', feedback:'确认结果并评价',
  pause_sla:'暂停 SLA 计时',resume_sla:'恢复 SLA 计时',remind:'催办工单',
  request_supplement:'退回市民补充材料',submit_supplement:'提交补充材料',
}
const outcomeLabels:Record<string,string> = {resolved:'已解决',partially_resolved:'部分解决',unresolved:'暂未解决'}
const ratingLabels:Record<FeedbackRating,string> = {satisfied:'满意',mostly_satisfied:'基本满意',dissatisfied:'不满意'}
const reasonLabels:Record<string,string> = {
  out_of_scope:'不属于受理范围', out_of_jurisdiction:'不属于本辖区', duplicate:'重复诉求',
  insufficient_information:'信息不足', handled_elsewhere:'已通过其他渠道处理',
  legal_or_review:'涉及司法或行政复议', other:'其他',
}
const sourceLabels:Record<string,string> = {
  web:'网页提交',
  web_form:'网页提交',
  'web-form':'网页提交',
  'web-pre-review':'智能预审提交',
  web_pre_review:'智能预审提交',
  'orchestrator-chat-draft':'智能对话建单',
  orchestrator_chat_draft:'智能对话建单',
  web_chat:'在线对话建单',
  'web-chat':'在线对话建单',
  chat:'在线对话建单',
  phone:'热线登记',
  hotline:'热线登记',
  '12345':'12345 热线登记',
  window:'窗口受理',
  walk_in:'窗口受理',
  mobile:'移动端提交',
  app:'移动端提交',
  miniprogram:'小程序提交',
  wechat:'微信端提交',
  api:'接口接入',
  seed:'系统导入',
  import:'批量导入',
}

export function ticketSourceLabel(source?:string|null):string {
  if(!source) return '未知来源'
  const normalized=source.trim().toLowerCase()
  return sourceLabels[normalized]??source
}

export function allowedActions(role:string|undefined,status:string):Action[] {
  // Admin handles exceptions (close/force paths); normal resolve stays with agent/department flow.
  if(role==='admin') return status==='pending'?['accept','reject','remind']:status==='accepted'?['assign','pause_sla','remind']:status==='assigned'?['process','pause_sla','remind']:status==='processing'?['pause_sla','remind']:status==='resolved'?['close']:[]
  if(role==='agent') return status==='pending'?['accept','reject','contact','remind']:status==='accepted'?['assign','contact','remind']:(status==='assigned'||status==='processing')?['remind']:[]
  // Department staff submit results via WorkOrderPanel; they do not self-resolve the parent ticket.
  if(role==='department_staff') return status==='assigned'?['process','pause_sla','remind']:status==='processing'?['note','pause_sla','remind']:[]
  if(role==='citizen') return ['pending','accepted','assigned','processing'].includes(status)?(['pending','accepted'].includes(status)?['contact','remind']:['remind']):status==='resolved'?['feedback']:[]
  return []
}

export function TicketDetailPage(){
  const {ticketId=''}=useParams(); const {user}=useAuth(); const {message}=App.useApp(); const nav=useNavigate(); const qc=useQueryClient()
  const location = useLocation()
  const [active,setActive]=useState<Action|null>(null)
  const [feedbackFollowUp,setFeedbackFollowUp]=useState(false)
  const [form]=Form.useForm<ActionFormValues>()
  const query=useQuery({queryKey:ticketKeys.detail(ticketId),queryFn:()=>getTicket(ticketId)})
  const attachments=useQuery({queryKey:attachmentKeys.ticket(ticketId),queryFn:()=>listAttachments(ticketId),enabled:Boolean(ticketId)})
  const departments=useQuery({queryKey:['departments'],queryFn:listDepartments,enabled:active==='assign'})
  const categories=useQuery({queryKey:['categories'],queryFn:listCategories})
  const assignDepartmentId = Form.useWatch('department_id', form)
  const assignStaff=useQuery({queryKey:['department-staff', assignDepartmentId], queryFn:()=>listDepartmentStaff(assignDepartmentId!), enabled:active==='assign' && typeof assignDepartmentId==='number' && assignDepartmentId>0})
  const mutation=useMutation({
    mutationFn:async(v:ActionFormValues)=>{
      const t=query.data!; const remark=v.remark||''
      if(active==='accept') return acceptTicket(t.ticket_id,{version:t.version,remark,category_id:v.category_id,priority:v.priority!})
      if(active==='assign') return assignTicket(t.ticket_id,{version:t.version,remark,department_id:v.department_id!,assigned_user_id:v.assigned_user_id})
      if(active==='contact') return updateContact(t.ticket_id,{version:t.version,remark,contact:v.contact})
      if(active==='reject') return rejectTicket(t.ticket_id,{version:t.version,remark,reason_code:v.reason_code!,rejection_detail:v.rejection_detail!,suggested_channel:v.suggested_channel,needs_supplement:v.needs_supplement||false})
      if(active==='close') return closeTicket(t.ticket_id,{version:t.version,remark,override_reason:v.override_reason!})
      if(active==='feedback') return submitTicketFeedback(t.ticket_id,{version:t.version,rating:v.rating!,comment:v.comment})
      if(active==='pause_sla') return pauseTicketSla(t.ticket_id,{version:t.version,remark,reason:v.reason!})
      if(active==='resume_sla') return resumeTicketSla(t.ticket_id,{version:t.version,remark})
      if(active==='remind') return remindTicket(t.ticket_id,{version:t.version,remark})
      if(active==='request_supplement') return requestTicketSupplement(t.ticket_id,{version:t.version,remark,supplement_reason:v.supplement_reason!})
      if(active==='submit_supplement') return submitTicketSupplement(t.ticket_id,{version:t.version,remark,supplement_content:v.supplement_content!})
      return ticketAction(t.ticket_id,active as 'process'|'note',t.version,remark)
    },
    onSuccess:(_data, values)=>{
      if(active==='feedback' && values.rating==='dissatisfied') setFeedbackFollowUp(true)
      else if(active==='feedback') setFeedbackFollowUp(false)
      message.success(values.rating==='dissatisfied'?'不满意已记录。坐席会回访；若要求重办，请提交申诉。':values.rating?'评价已记录，工单将进入办结。':'操作已完成，工单数据已刷新')
      setActive(null);form.resetFields();void qc.invalidateQueries({queryKey:ticketKeys.all});void qc.invalidateQueries({queryKey:ticketKeys.detail(ticketId)});void qc.invalidateQueries({queryKey:aftercareKeys.all})
    },
    onError:e=>{if(e instanceof ApiError&&e.status===409){message.warning('数据已被他人更新，已为你加载最新工单');void qc.invalidateQueries({queryKey:ticketKeys.detail(ticketId)})}else message.error(e instanceof Error?e.message:'操作失败')},
  })
  if(query.isLoading)return <WorkspaceLoading label="正在加载工单详情" />
  if(query.isError||!query.data)return <ErrorState error={query.error} retry={()=>query.refetch()}/>
  const t=query.data; let actions=allowedActions(user?.role,t.status);if(t.sla_paused_at)actions=actions.map(a=>a==='pause_sla'?'resume_sla':a)
  if(t.incident)actions=actions.filter(action=>!['assign','process'].includes(action))
  if(t.collaboration_status==='awaiting_citizen')actions=actions.filter(action=>action!=='accept'&&action!=='assign')
  const isMultiDepartment=t.work_orders.length>1||t.work_orders.some(order=>order.task_type!=='primary')
  if(isMultiDepartment&&['department_staff','admin'].includes(user?.role||''))actions=actions.filter(a=>!['process','note'].includes(a))
  if(['agent','admin'].includes(user?.role||'')&&['pending','accepted'].includes(t.status)&&t.collaboration_status!=='awaiting_citizen')actions.push('request_supplement')
  if(user?.role==='citizen'&&t.collaboration_status==='awaiting_citizen')actions=['submit_supplement']
  const openAction=(action:Action)=>{form.resetFields();if(action==='reject')form.setFieldsValue({needs_supplement:false});if(action==='accept')form.setFieldsValue({priority:'normal'});if(action==='assign'){const category=categories.data?.find(c=>c.id===t.category_id);form.setFieldsValue({department_id:category?.default_department_id||undefined})}setActive(action)}
  const ticketListPath = user?.role === 'department_staff' ? '/department/tickets' : `/${user?.role ?? 'citizen'}/tickets`
  const listSearch = location.state?.ticketListSearch
  const returnPath = typeof listSearch === 'string' && listSearch.startsWith('?') ? ticketListPath + listSearch : ticketListPath
  const latestHistory=[...t.history].sort((a,b)=>dayjs(b.created_at).valueOf()-dayjs(a.created_at).valueOf())[0]
  const slaMessage=({overdue:'已超时',due_soon:'即将超时',paused:'计时已暂停',on_track:'时限正常',completed_on_time:'按时办结',completed_late:'超时办结',not_applicable:'不适用'} as Record<string,string>)[t.sla_state]
  const slaDetail=t.sla_state==='completed_on_time'?'结果已在办理时限内形成':t.sla_state==='not_applicable'?'不予受理的工单不纳入办理时限统计':t.sla_paused_at?`暂停原因：${t.sla_pause_reason}`:t.remaining_seconds!=null?`${t.remaining_seconds<0?'超出':'剩余'} ${Math.floor(Math.abs(t.remaining_seconds)/3600)} 小时 ${Math.floor(Math.abs(t.remaining_seconds)%3600/60)} 分钟`:'暂无截止时间'
  const slaBudget = t.sla_budget_seconds ?? 0
  const remaining = t.remaining_seconds
  const publicAttachments=(attachments.data?.items??[]).filter(item=>item.visibility==='public')
  const attachmentTypeNames:Record<string,string>={citizen_material:'市民补充材料',site_photo:'现场照片',official_document:'办理文书',processing_proof:'处理证明',other:'其他材料'}
  const scanStatusNames:Record<string,string>={clean:'安全扫描通过',skipped:'未扫描'}
  const needsReview = ['agent','admin'].includes(user?.role||'') && t.status==='processing' && t.collaboration_status==='awaiting_review'
  const canAppeal = user?.role==='citizen' && (t.status==='resolved' || t.status==='closed')
  const quietActions = new Set<Action>(['remind','pause_sla','resume_sla','note','contact'])
  const promoteRemind = user?.role==='agent' && t.collaboration_status==='awaiting_summary'
  const primaryActions = promoteRemind ? actions.filter(action=>action==='remind') : actions.filter(action=>!quietActions.has(action))
  const moreActions = promoteRemind ? actions.filter(action=>action!=='remind') : actions.filter(action=>quietActions.has(action))
  const canGoSummarize = t.collaboration_status==='awaiting_summary' && (user?.role==='admin' || (user?.role==='department_staff' && t.assigned_department_id===user.department_id))
  const nextSentence = t.collaboration_status==='awaiting_summary'
    ? (canGoSummarize ? '下一步：请汇总最终答复' : `下一步：由${t.department_name||'主办部门'}汇总最终答复`)
    : t.collaboration_status==='awaiting_review' ? '下一步：请坐席审核办结'
    : t.collaboration_status==='awaiting_dispatch' ? '下一步：请坐席重新派发'
    : t.collaboration_status==='awaiting_citizen' ? '下一步：请市民补充材料'
    : t.collaboration_status==='disputed' ? '下一步：请管理员协调归属'
    : null
  const isCitizen = user?.role === 'citizen'
  const showReceipt = isCitizen && ['resolved', 'closed'].includes(t.status)
  const latestFocusSummary = (showReceipt ? t.public_reply || t.resolution_summary : t.resolution_summary || t.public_reply)
    || latestHistory?.content || latestHistory?.remark || '工单已登记，正在按流程流转处理中'
  return <>
    <header className="ticket-print-header">
      <div>
        <div className="ticket-print-kicker">CIVICECHO · 政务诉求办理单</div>
        <h2 className="ticket-print-title">倾听助手工单详情归档单</h2>
      </div>
      <div className="ticket-print-meta">
        <span>工单编号：{t.ticket_id}</span>
        <span>打印时间：{dayjs().format('YYYY-MM-DD HH:mm')}</span>
      </div>
    </header>
    <PageHeader title={t.ticket_id} description={`${isCitizen ? '' : `版本 ${t.version} · `}最后更新 ${dayjs(t.updated_at).format('YYYY-MM-DD HH:mm')}`} extra={<Space wrap><Button className="print-hide" onClick={() => nav(returnPath)}>返回列表</Button>
      {user?.role === 'department_staff' && <Button className="print-hide" href="#department-work-orders">查看协同任务</Button>}
      {user?.role === 'department_staff' && ['assigned', 'processing'].includes(t.status) && t.assigned_department_id === user.department_id && <Link className="print-hide" to={`/department/intelligence?ticket=${encodeURIComponent(t.ticket_id)}`}>打开 AI 办件辅助</Link>}
      <Button className="print-hide" icon={<PrinterOutlined />} onClick={() => window.print()}>打印工单</Button>
      <TicketStatusTag status={t.status} label={t.status_label}/></Space>}/>
    {feedbackFollowUp&&<Alert showIcon type="warning" style={{marginBottom:20}} title="不满意已记录" description="坐席会电话回访。如果要求重新办理，请提交申诉，每张工单最多两次，不会自动退回部门。" action={<Link to={`/citizen/aftercare?ticket=${encodeURIComponent(t.ticket_id)}`}>提交申诉</Link>}/>}
    {t.collaboration_status==='awaiting_citizen'&&<Alert showIcon type="warning" title="工单正在等待市民补充材料" description={t.supplement_reason} style={{marginBottom:20}}/>}

    <Card className="surface detail-card handling-focus-card ce-detail-focus" data-testid="ticket-focus-bar">
      <div className="ce-detail-focus-row">
        <div className="ce-detail-focus-summary">
          <div className="ce-detail-focus-head">
            <span className="ce-detail-focus-kicker">{showReceipt ? '您的办理回执' : t.resolution_summary || t.public_reply ? '最新答复摘要' : '最新办理进展'}</span>
            {t.handling_round > 1 && <span className="ce-cobalt-tag">第 {t.handling_round} 轮重办</span>}
          </div>
          {showReceipt && <h2 className="receipt-subject">{t.description}</h2>}
          <div className="ce-detail-focus-text">{latestFocusSummary}</div>
          {showReceipt && <p className="receipt-signature">{[t.department_name, t.resolved_at && dayjs(t.resolved_at).format('YYYY-MM-DD HH:mm')].filter(Boolean).join(' · ')}</p>}
        </div>
        {(actions.length>0||needsReview||canAppeal||canGoSummarize)&&<div className="ce-detail-focus-actions action-bar print-hide">
          {nextSentence&&<span className="ce-detail-next">{nextSentence}</span>}
          {canGoSummarize&&<Button type="primary" onClick={()=>document.getElementById('department-work-orders')?.scrollIntoView({behavior:'smooth'})}>去汇总</Button>}
          {needsReview&&<Button type="primary" onClick={()=>document.getElementById('review-resolve-action')?.click()}>审核办结</Button>}
          {primaryActions.map(a=><Button key={a} type={['accept','assign','process','close','feedback','remind'].includes(a)?'primary':'default'} danger={a==='reject'} icon={a==='assign'?<SendOutlined/>:a==='contact'?<EditOutlined/>:a==='reject'?<CloseOutlined/>:a==='remind'?<BellOutlined/>:['pause_sla','resume_sla'].includes(a)?<ClockCircleOutlined/>:<CheckOutlined/>} onClick={()=>openAction(a)}>{labels[a]}</Button>)}
          {moreActions.length>0&&<Dropdown menu={{items:moreActions.map(a=>({key:a,label:labels[a],danger:a==='reject',onClick:()=>openAction(a)}))}}><Button>更多办理</Button></Dropdown>}
          {canAppeal&&<Link to={`/citizen/aftercare?ticket=${encodeURIComponent(t.ticket_id)}`}>提交申诉</Link>}
        </div>}
      </div>
    </Card>
    {isCitizen && <div className="print-hide"><CitizenTicketJourney status={t.status} /></div>}

    <div className="detail-grid"><div>
      <Card title="诉求内容" className="surface detail-card"><div className="description-block">{t.description}</div><Divider/><Descriptions column={{xs:1,sm:2}} items={[
        {key:'type',label:'诉求类型',children:t.request_type},{key:'category',label:'三级分类',children:t.category_path||'待坐席确认'},
        {key:'priority',label:'确认优先级',children:({normal:'普通',expedited:'加急',urgent:'紧急',major:'重大事件'} as Record<string,string>)[t.priority]||t.priority},{key:'requested',label:'市民紧急程度参考',children:({normal:'普通',expedited:'加急',urgent:'紧急',major:'重大事件'} as Record<string,string>)[t.requested_priority||'']||t.requested_priority||'未提出'},
        {key:'location',label:'地点',children:t.location},{key:'time',label:'发生时间',children:t.occurred_at_text||'未提供'},
        {key:'target',label:'涉及对象',children:t.target||'未提供'},{key:'contact',label:'联系方式',children:t.contact||'未提供'},
        {key:'creator',label:'创建人',children:t.creator_name||'会话用户'},{key:'source',label:'来源',children:ticketSourceLabel(t.source)},
      ]}/></Card>
      {t.resolution_summary&&<Card title="部门处理结果" className="surface detail-card" style={{marginTop:20}}><Descriptions column={1} items={[
        {key:'summary',label:'结果摘要',children:t.resolution_summary},
        {key:'measures',label:'处理措施',children:<Typography.Paragraph style={{whiteSpace:'pre-wrap',margin:0}}>{t.resolution_measures}</Typography.Paragraph>},
        {key:'outcome',label:'解决情况',children:outcomeLabels[t.resolution_outcome||'']||t.resolution_outcome},
        ...(!showReceipt ? [{key:'reply',label:'对市民公开答复',children:<Typography.Paragraph style={{whiteSpace:'pre-wrap',margin:0}}>{t.public_reply}</Typography.Paragraph>}] : []),
        ...(!isCitizen && t.internal_note?[{key:'internal',label:'内部备注',children:<Alert type="warning" showIcon title={t.internal_note}/>}]:[]),
      ]}/></Card>}
      {t.rejection_reason_code&&<Card title="不予受理说明" className="surface detail-card" style={{marginTop:20}}><Descriptions column={1} items={[
        {key:'reason',label:'标准原因',children:reasonLabels[t.rejection_reason_code]||t.rejection_reason_code},
        {key:'detail',label:'详细说明',children:t.rejection_detail},{key:'channel',label:'建议办理渠道',children:t.suggested_channel||'未提供'},
        {key:'supplement',label:'需要补充材料',children:t.needs_supplement?'是':'否'},
      ]}/></Card>}
      <Card title="办理时间线" className="surface detail-card ticket-lifecycle-card">
        <TicketLifecycle ticket={t} showWorkOrders={!isCitizen} />
      </Card>
      {user && <TicketIncidentPanel ticket={t} user={user}/>}
      {!isCitizen && (
        <section id="department-work-orders" className="ticket-work-orders" aria-label="部门协同任务">
          <WorkOrderPanel ticket={t} user={user!} onChanged={()=>{void qc.invalidateQueries({queryKey:ticketKeys.all});void qc.invalidateQueries({queryKey:ticketKeys.detail(ticketId)});void qc.invalidateQueries({queryKey:aftercareKeys.all})}} collapseCompleted/>
        </section>
      )}

      <Collapse
        className="surface detail-card print-hide"
        style={{marginTop:20,background:'#fff'}}
        defaultActiveKey={t.collaboration_status==='awaiting_citizen' ? ['attachments'] : undefined}
        items={[
          ...(!isCitizen ? [{
            key:'audit',
            label:'审计记录（办理轨迹）',
            children: <Alert type="info" showIcon title="工单级审计以状态历史与操作备注为准；系统级审计日志请在管理后台“审计”中按工单号检索。"/>,
          }] : []),
          {
            key:'attachments',
            label:'附件材料',
            children: <AttachmentPanel ticketId={t.ticket_id} status={t.status} user={user}/>,
          },
          ...(user && ['department_staff','agent','admin'].includes(user.role) ? [{
            key:'ai',
            label:'AI 调用与办件建议',
            children: <AiCaseAssistant ticket={t} />,
          }] : []),
        ]}
      />
    </div><aside><Card title="SLA 时限" className={`surface detail-card sla-card ${t.sla_state}`}><Alert showIcon type={t.sla_state==='overdue'||t.sla_state==='completed_late'?'error':t.sla_state==='due_soon'?'warning':t.sla_state==='paused'||t.sla_state==='not_applicable'?'info':'success'} title={slaMessage} description={slaDetail}/>
      {remaining != null && slaBudget > 0 && t.sla_state !== 'paused' && <progress
        className="ticket-sla-progress" aria-label="当前阶段已用时限" max={slaBudget} value={Math.min(slaBudget, Math.max(0, slaBudget - remaining))} />}
      <Descriptions style={{marginTop:16}} column={1} items={[
      {key:'accept_due',label:'应受理时间',children:t.accept_due_at?dayjs(t.accept_due_at).format('YYYY-MM-DD HH:mm'):'—'},{key:'resolve_due',label:'应办结时间',children:t.resolve_due_at?dayjs(t.resolve_due_at).format('YYYY-MM-DD HH:mm'):'—'},{key:'actual_accept',label:'实际受理时间',children:t.accepted_at?dayjs(t.accepted_at).format('YYYY-MM-DD HH:mm'):'—'},{key:'actual_close',label:'实际办结时间',children:t.closed_at?dayjs(t.closed_at).format('YYYY-MM-DD HH:mm'):'—'},{key:'paused',label:'累计暂停',children:`${Math.floor(t.total_paused_seconds/60)} 分钟`},{key:'reminders',label:'催办次数',children:`${t.reminder_count} 次`},
    ]}/></Card><Card title="办理信息" className="surface detail-card" style={{marginTop:20}}><Descriptions column={1} items={[
      {key:'status',label:'当前状态',children:<TicketStatusTag status={t.status} label={t.status_label}/>},{key:'department',label:'责任部门',children:t.department_name||((t.status==='pending'||t.status==='accepted')?'待派发':'未分派')},
      {key:'assignee',label:'承办人',children:t.assignee_name||'未指定'},{key:'created',label:'创建时间',children:dayjs(t.created_at).format('YYYY-MM-DD HH:mm')},
      {key:'resolved',label:'解决时间',children:t.resolved_at?dayjs(t.resolved_at).format('YYYY-MM-DD HH:mm'):'—'},
      {key:'closed',label:'办结方式',children:closureTypeLabel(t.closure_type)},
      {key:'round',label:'处理轮次',children:t.handling_round>1?`第 ${t.handling_round} 轮（重新办理）`:'第 1 轮'},
    ]}/></Card></aside></div>
    <section className="ticket-print-attachments print-only" aria-label="公开附件材料清单">
      <h3>公开附件材料清单</h3>
      {publicAttachments.length > 0 ? (
        <table className="ticket-print-table">
          <thead>
            <tr>
              <th>文件名</th>
              <th>材料类型</th>
              <th>文件大小</th>
              <th>安全核验</th>
            </tr>
          </thead>
          <tbody>
            {publicAttachments.map(item => (
              <tr key={item.id}>
                <td>{item.original_filename}</td>
                <td>{attachmentTypeNames[item.attachment_type] || item.attachment_type}</td>
                <td>{item.size_bytes < 1024 ? `${item.size_bytes} B` : `${(item.size_bytes / 1024).toFixed(1)} KB`}</td>
                <td>{scanStatusNames[item.scan_status] || item.scan_status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="ticket-print-empty">本工单暂无公开附件材料。</p>
      )}
    </section>
    <footer className="ticket-print-footer print-only" aria-label="归档签章栏">
      <div className="ticket-print-sign-grid">
        <div><span>责任部门：</span><strong>{t.department_name || '待派发'}</strong></div>
        <div><span>承办人签章：</span><span className="ticket-print-sign-line" /></div>
        <div><span>复核人签章：</span><span className="ticket-print-sign-line" /></div>
        <div><span>归档编号：</span><strong>{t.ticket_id} · v{t.version}</strong></div>
      </div>
      <div className="ticket-print-foot-note">本归档单由倾听助手（CivicEcho）政务诉求协同系统生成，AI 仅提供只读辅助建议，办理结论以人工核实为准。</div>
    </footer>
    <Modal title={active?labels[active]:''} open={!!active} onCancel={()=>setActive(null)} onOk={()=>form.submit()} confirmLoading={mutation.isPending} okText="确认提交" cancelText="取消" destroyOnHidden>
      <Form form={form} layout="vertical" onFinish={v=>mutation.mutate(v)}>
        {active==='accept'&&<><Alert type="info" showIcon message="市民填写的紧急程度仅作参考；分类和最终优先级由坐席确认，并据此生成 SLA。" style={{marginBottom:16}}/><Form.Item name="category_id" label="末级诉求分类" rules={[{required:true,message:'请选择末级诉求分类'}]}><Select showSearch optionFilterProp="label" options={categories.data?.filter(c=>c.is_active&&!categories.data?.some(child=>child.parent_id===c.id&&child.is_active)).map(c=>({value:c.id,label:`${c.name} · ${c.code}`}))}/></Form.Item><Form.Item name="priority" label="确认优先级" rules={[{required:true}]}><Select options={[{value:'normal',label:'普通'},{value:'expedited',label:'加急'},{value:'urgent',label:'紧急'},{value:'major',label:'重大事件'}]}/></Form.Item></>}
        {active==='assign'&&<><Form.Item name="department_id" label="责任部门" rules={[{required:true,message:'请选择责任部门'}]}><Select options={departments.data?.filter(d=>d.is_active).map(d=>({value:d.id,label:d.name}))} onChange={()=>form.setFieldValue('assigned_user_id', undefined)}/></Form.Item><Form.Item name="assigned_user_id" label="承办人（可选）"><Select allowClear disabled={!assignDepartmentId} loading={assignStaff.isLoading} placeholder={assignDepartmentId?'不指定则由部门自行认领':'请先选择责任部门'} options={assignStaff.data?.filter(u=>u.is_active).map(u=>({value:u.id,label:u.display_name===u.username?u.username:`${u.display_name}（${u.username}）`}))}/></Form.Item>{assignDepartmentId && !assignStaff.isLoading && (assignStaff.data?.filter(u=>u.is_active).length??0)===0 && <Alert type="warning" showIcon style={{marginBottom:16}} title="这个部门还没有承办人，派发后只有管理员能代为汇总。" />}</>}
        {active==='contact'&&<Form.Item name="contact" label="新联系方式"><Input placeholder="手机号或其他有效联系方式"/></Form.Item>}
        {active==='reject'&&<><Form.Item name="reason_code" label="不予受理标准原因" rules={[{required:true,message:'请选择标准原因'}]}><Select options={Object.entries(reasonLabels).map(([value,label])=>({value,label}))}/></Form.Item><Form.Item name="rejection_detail" label="对市民的详细说明" rules={[{required:true,message:'请填写详细说明'},{min:2}]}><Input.TextArea rows={4} maxLength={2000} showCount/></Form.Item><Form.Item name="suggested_channel" label="建议办理渠道（可选）"><Input maxLength={500} showCount/></Form.Item><Form.Item name="needs_supplement" label="需要市民补充材料" valuePropName="checked"><Switch/></Form.Item></>}
        {active==='close'&&<><Alert type="warning" showIcon message="市民尚未确认。管理员代办结必须说明依据，原因将对市民公开。" style={{marginBottom:16}}/><Form.Item name="override_reason" label="代办结原因" rules={[{required:true,message:'请填写管理员代办结原因'},{min:2}]}><Input.TextArea rows={4} maxLength={2000} showCount/></Form.Item></>}
        {active==='feedback'&&<><Alert type="info" showIcon message="满意或基本满意将直接办结。不满意只记录意见并安排回访；要求重办请另行申诉，每张工单最多两次。" style={{marginBottom:16}}/><Form.Item name="rating" label="满意度" rules={[{required:true,message:'请选择满意度'}]}><Radio.Group options={Object.entries(ratingLabels).map(([value,label])=>({value,label}))}/></Form.Item><Form.Item noStyle dependencies={['rating']}>{({getFieldValue})=><Form.Item name="comment" label={getFieldValue('rating')==='dissatisfied'?'不满意原因':'评价内容（可选）'} rules={getFieldValue('rating')==='dissatisfied'?[{required:true,message:'请说明不满意的原因'},{min:2}]:[]}><Input.TextArea rows={4} maxLength={2000} showCount/></Form.Item>}</Form.Item></>}
        {active==='pause_sla'&&<><Alert type="warning" showIcon message="暂停期间截止时间会冻结；恢复时会按实际暂停时长顺延。" style={{marginBottom:16}}/><Form.Item name="reason" label="暂停原因" rules={[{required:true,message:'请填写暂停原因'},{min:2}]}><Input.TextArea rows={3} maxLength={500} showCount/></Form.Item></>}
        {active==='resume_sla'&&<Alert type="info" showIcon message="恢复后系统会自动顺延应受理/应办结时间。" style={{marginBottom:16}}/>}
        {active==='remind'&&<Alert type="info" showIcon message="本次催办将计入次数并写入公开办理记录和审计日志。" style={{marginBottom:16}}/>}
        {active==='request_supplement'&&<><Alert type="warning" showIcon message="市民可在此工单上传附件并填写补充说明；提交后回到坐席继续受理。" style={{marginBottom:16}}/><Form.Item name="supplement_reason" label="需要补充的材料或信息" rules={[{required:true,message:'请说明需要补充的内容'},{min:2}]}><Input.TextArea rows={4} maxLength={2000} showCount/></Form.Item></>}
        {active==='submit_supplement'&&<><Alert type="info" showIcon message="照片和文件可以直接在下方上传，然后再填写补充说明。" style={{marginBottom:16}}/><div style={{marginBottom:16}}><AttachmentPanel ticketId={t.ticket_id} status={t.status} user={user}/></div><Form.Item name="supplement_content" label="补充说明" rules={[{required:true,message:'请填写补充说明'},{min:2}]}><Input.TextArea rows={4} maxLength={5000} showCount/></Form.Item></>}
        {active!=='feedback'&&<Form.Item name="remark" label="操作备注" rules={[{required:true,message:'请填写操作备注'},{min:2,message:'备注至少 2 个字符'}]}><Input.TextArea rows={4} maxLength={2000} showCount placeholder="说明本次操作原因或内部处理意见"/></Form.Item>}
      </Form>
    </Modal>
  </>
}
