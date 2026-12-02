from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from app.api.initiatives import _visible_members
from app.services.initiative_statistics import capture_windows, window_statistics


def test_governance_counts_match_filtered_pages_and_department_scope():
    from uuid import uuid4
    from sqlalchemy import func, select
    from app.api.initiatives import list_initiatives
    from app.authorization import Principal
    from app.database import SessionLocal
    from app.models import CategoryModel, DepartmentModel, InitiativeModel, UserModel
    from app.repositories.analytics import AnalyticsRepository

    with SessionLocal() as db:
        now = db.scalar(select(func.now()))
        key = uuid4().hex
        depts = [DepartmentModel(code=prefix + key, name=prefix) for prefix in ('north', 'south')]
        category = CategoryModel(code=key, name='市政', level=3)
        owner = UserModel(username=key, password_hash='unused', role='admin', display_name='负责人')
        db.add_all([*depts, category, owner])
        db.flush()
        repo = AnalyticsRepository(db)
        before = repo.initiative_counts()
        for index, (status, days) in enumerate([
            ('draft', -1), ('active', -1), ('closed', -1), ('awaiting_review', 1),
            ('awaiting_review', 0), *[('awaiting_review', -1)] * 21,
        ]):
            db.add(InitiativeModel(
                id=str(uuid4()), title=f'专项 {index}', place_key=key, category_id=category.id,
                department_id=depts[int(index == 4)].id, owner_user_id=owner.id, status=status,
                baseline_start=now - timedelta(days=4), baseline_end=now - timedelta(days=2),
                review_due_at=now + timedelta(days=days),
            ))
        db.flush()
        counts = repo.initiative_counts()
        admin = Principal('user', owner.id, key, 'admin')
        for stage, added in {'draft': 1, 'active': 1, 'closed': 1, 'observing': 1, 'review_due': 22}.items():
            assert counts[stage] - before.get(stage, 0) == added
            page = list_initiatives(page=1, page_size=1, stage=stage, db=db, principal=admin).data
            assert page['total'] == counts[stage]
            assert page['items'][0]['stage'] == stage
        staff = Principal('user', department_id=depts[0].id, role='department_staff')
        pages = [list_initiatives(page=n, page_size=20, stage='review_due', db=db, principal=staff).data
                 for n in (1, 2)]
        rows = pages[0]['items'] + pages[1]['items']
        assert pages[0]['total'] == pages[1]['total'] == len({row['id'] for row in rows}) == 21
        assert all(row['department_id'] == depts[0].id and row['stage'] == 'review_due' for row in rows)


def test_review_membership_and_counts_share_one_read():
    now = datetime.now(timezone.utc)
    incident = SimpleNamespace(id="one", title="Event", occurred_at=now - timedelta(hours=1), recurrence_of_id="prior")
    other = SimpleNamespace(id="two", title="Second", occurred_at=now - timedelta(hours=1), recurrence_of_id=None)
    class DB:
        calls = 0
        def execute(self, query):
            self.calls += 1
            return [(incident, "ticket-1", 1, "one"), (incident, "ticket-1", 2, "one"), (other, "ticket-2", 2, None)]
    db = DB()
    captured = capture_windows(db, SimpleNamespace(id="init", category_id=1, place_key="place"), {"baseline": (now - timedelta(days=1), now)}, now)
    assert db.calls == 1
    stats = window_statistics(captured["baseline"], captured["baseline"]["members"])
    assert (stats["incidents"], stats["recurrences"], stats["reports"]) == (2, 1, 2)
    assert [item["id"] for item in captured["linked"]["members"]] == ["one"]


def test_department_membership_requires_frozen_and_current_authorization():
    class DB:
        def scalars(self, statement):
            return ["still-authorized", "newly-authorized"]
    members = [{"id": "still-authorized", "departments": [3]}, {"id": "revoked", "departments": [3]}, {"id": "newly-authorized", "departments": [4]}]
    principal = SimpleNamespace(role="department_staff", department_id=3)
    assert [item["id"] for item in _visible_members(DB(), principal, members)] == ["still-authorized"]


def test_showcase_missing_or_outside_department_returns_empty():
    from app.api.initiatives import showcase
    class DB:
        def __init__(self, row):
            self.row = row
        def get(self, model, key):
            return self.row
    admin = SimpleNamespace(role='admin', kind='user')
    staff = SimpleNamespace(role='department_staff', department_id=3, kind='user')
    row = SimpleNamespace(id='case', title='案例', department_id=4)
    assert showcase(db=DB(None), principal=admin).data is None
    assert showcase(db=DB(row), principal=staff).data is None
    assert showcase(db=DB(row), principal=admin).data['id'] == 'case'


def test_postgres_api_rounds_scope_and_late_commit():
    """Review freezes committed membership; each reader sees only authorized events."""
    from uuid import uuid4
    from sqlalchemy import func, select
    from fastapi.testclient import TestClient
    from app.database import SessionLocal
    from app.main import app
    from app.models import (CategoryModel, DepartmentModel, IncidentModel, InitiativeModel,
                            InitiativeRoundModel, UserModel, WorkOrderModel)
    from app.security import create_access_token
    from app.services.incidents import place_key

    token = uuid4().hex
    now = datetime.now(timezone.utc)
    location = '治理测试' + token
    with SessionLocal.begin() as db:
        dept_a = DepartmentModel(code='a' + token, name='部门甲' + token)
        dept_b = DepartmentModel(code='b' + token, name='部门乙' + token)
        cat = CategoryModel(code='c' + token, name='分类' + token, level=3)
        db.add_all([dept_a, dept_b, cat])
        db.flush()
        admin = UserModel(username='admin' + token, password_hash='unused', role='admin', display_name='管理员')
        staff = UserModel(username='staff' + token, password_hash='unused', role='department_staff',
                          display_name='甲部门', department_id=dept_a.id)
        outsider = UserModel(username='other' + token, password_hash='unused', role='department_staff',
                             display_name='乙部门', department_id=dept_b.id)
        db.add_all([admin, staff, outsider])
        db.flush()
        ids = {'admin': admin.id, 'staff': staff.id, 'other': outsider.id,
               'a': dept_a.id, 'b': dept_b.id, 'category': cat.id}
        private_id, visible_id = str(uuid4()), str(uuid4())
        private = IncidentModel(id=private_id, title='乙部门事件', location=location, place_key=place_key(location),
                                category_id=cat.id, occurred_at=now - timedelta(seconds=10))
        visible = IncidentModel(id=visible_id, title='甲部门复发', location=location, place_key=place_key(location),
                                category_id=cat.id, occurred_at=now - timedelta(seconds=9), recurrence_of_id=private_id, status='processing')
        db.add(private)
        db.flush()
        db.add(visible)
        db.flush()
        for incident_id, department in [(private_id, dept_b.id), (visible_id, dept_a.id)]:
            db.add(WorkOrderModel(id=str(uuid4()), work_order_no=uuid4().hex, incident_id=incident_id,
                                  incident_round=1, task_type='primary', department_id=department,
                                  status='pending', instructions='核查'))

    client = TestClient(app)
    def call(actor, method, path, payload=None, expected=200):
        role = 'admin' if actor == 'admin' else 'department_staff'
        response = client.request(method, '/api/v1' + path, json=payload,
                                  headers={'Authorization': 'Bearer ' + create_access_token(ids[actor], role)})
        assert response.status_code == expected, response.text
        return response.json().get('data')

    item = call('admin', 'POST', '/initiatives', {
        'title': '治理测试', 'location': location, 'category_id': ids['category'],
        'department_id': ids['a'], 'owner_user_id': ids['staff'],
        'baseline_start': (now - timedelta(seconds=20)).isoformat(),
        'baseline_end': (now - timedelta(seconds=1)).isoformat(),
        'review_due_at': now.isoformat(),
    }, expected=201)
    path = '/initiatives/' + item['id']
    for incident_id in [private_id, visible_id]:
        item = call('admin', 'POST', path + '/link', {'version': item['version'],
                    'incident_id': incident_id, 'remark': '纳入相关事件'})
    admin_view = call('admin', 'GET', path)
    staff_view = call('staff', 'GET', path)
    assert admin_view['aggregate_policy'] == 'all_matching_incidents'
    assert admin_view['baseline']['incidents'] == 2
    assert staff_view['aggregate_policy'] == 'authorized_department_incidents'
    assert staff_view['baseline']['incidents'] == 1
    for window in ['baseline', 'linked']:
        items = call('staff', 'GET', path + '/incidents?window=' + window)['items']
        assert [x['id'] for x in items] == [visible_id]
        assert items[0]['recurrence_of_id'] is None and items[0]['is_recurrence']
    call('other', 'GET', path, expected=403)
    # The public incident endpoints apply the same parent scope, including list
    # pages and the normal detail endpoint; coordinators retain the relation.
    incident_detail = call('staff', 'GET', '/incidents/' + visible_id)
    assert incident_detail['recurrence_of_id'] is None
    task = incident_detail['tasks'][0]
    submitted = call('staff', 'POST', f"/incidents/{visible_id}/tasks/{task['id']}/submit", {
        'version': task['version'], 'remark': '核查完成', 'result_summary': '现场已核查',
        'result_measures': '完成现场排水', 'result_outcome': 'resolved', 'public_content': '排水已完成',
    })
    assert submitted['incident']['recurrence_of_id'] is None
    assert call('admin', 'GET', '/incidents/' + visible_id)['recurrence_of_id'] == private_id
    incident_page = call('staff', 'GET', '/incidents?page_size=100')
    match = next(entry for entry in incident_page['items'] if entry['id'] == visible_id)
    assert match['recurrence_of_id'] is None
    # A current assignment to the parent makes the reference visible again.
    parent_order = str(uuid4())
    with SessionLocal.begin() as db:
        db.add(WorkOrderModel(id=parent_order, work_order_no=uuid4().hex, incident_id=private_id,
                              incident_round=1, task_type='support', department_id=ids['a'],
                              status='pending', instructions='共同核查'))
    assert call('staff', 'GET', '/incidents/' + visible_id)['recurrence_of_id'] == private_id
    assert call('staff', 'GET', path + '/incidents?window=baseline')['total'] == 2
    with SessionLocal.begin() as db:
        db.delete(db.get(WorkOrderModel, parent_order))
    item = call('admin', 'POST', path + '/start', {'version': item['version'], 'remark': '开始治理'})

    def implement_and_due(version, measure):
        result = call('staff', 'POST', path + '/implement', {'version': version, 'remark': '执行措施', 'measures': measure})
        with SessionLocal.begin() as db:
            row = db.get(InitiativeModel, item['id'])
            row.implemented_at = now - timedelta(minutes=2)
            row.review_due_at = now - timedelta(seconds=1)
            number = db.scalar(select(func.max(InitiativeRoundModel.number)).where(InitiativeRoundModel.initiative_id == item['id']))
            round = db.get(InitiativeRoundModel, (item['id'], number))
            round.implemented_at = row.implemented_at
        return result

    item = implement_and_due(item['version'], '第一轮措施')
    # A separate transaction inserts a baseline event with an old created_at but
    # cannot commit until after the review reads and freezes its visible members.
    late_id = str(uuid4())
    late = SessionLocal()
    late.add(IncidentModel(id=late_id, title='迟提交事件', location=location, place_key=place_key(location),
                           category_id=ids['category'], occurred_at=now - timedelta(seconds=8),
                           created_at=now - timedelta(days=1)))
    late.flush()
    try:
        item = call('admin', 'POST', path + '/review', {'version': item['version'], 'remark': '第一轮复查',
                    'conclusion': '第一轮结论', 'continue_work': True})
    finally:
        late.commit()
        late.close()
    assert item['review_snapshot']['baseline']['incidents'] == 2
    frozen = call('admin', 'GET', path + '/incidents?window=baseline&round_number=1')
    assert frozen['total'] == 2 and late_id not in [x['id'] for x in frozen['items']]
    assert call('staff', 'GET', path + '/incidents?window=linked&round_number=1')['total'] == 1
    item = implement_and_due(item['version'], '第二轮措施')
    item = call('admin', 'POST', path + '/review', {'version': item['version'], 'remark': '第二轮复查',
                'conclusion': '第二轮结论'})
    detail = call('admin', 'GET', path)
    assert [(r['measures'], r['conclusion']) for r in detail['rounds']] == [
        ('第一轮措施', '第一轮结论'), ('第二轮措施', '第二轮结论')]
    assert detail['rounds'][0]['baseline']['incidents'] == 2
    assert detail['rounds'][1]['baseline']['incidents'] == 3
    assert call('admin', 'GET', path + '/incidents?window=baseline&round_number=1')['total'] == 2
    assert call('admin', 'GET', path + '/incidents?window=baseline&round_number=2')['total'] == 3
    assert call('staff', 'GET', path)['rounds'][0]['baseline']['incidents'] == 1
    # A new event after closure is a live check, never a rewrite of either review.
    post_id = str(uuid4())
    with SessionLocal.begin() as db:
        db.add(IncidentModel(id=post_id, title='结项后复发', location=location, place_key=place_key(location),
                             category_id=ids['category'], occurred_at=datetime.now(timezone.utc),
                             recurrence_of_id=visible_id, status='processing'))
        db.flush()
        db.add(WorkOrderModel(id=str(uuid4()), work_order_no=uuid4().hex, incident_id=post_id,
                              incident_round=1, task_type='primary', department_id=ids['a'],
                              status='pending', instructions='人工核查'))
    # An event exactly at the review time is not after closure.
    boundary_id = str(uuid4())
    with SessionLocal.begin() as db:
        reviewed_at = db.get(InitiativeRoundModel, (item['id'], 2)).reviewed_at
        db.add(IncidentModel(id=boundary_id, title='边界事件', location=location, place_key=place_key(location),
                             category_id=ids['category'], occurred_at=reviewed_at, status='processing'))
    hidden_post = str(uuid4())
    with SessionLocal.begin() as db:
        db.add(IncidentModel(id=hidden_post, title='其他部门结项后事件', location=location,
                             place_key=place_key(location), category_id=ids['category'],
                             occurred_at=datetime.now(timezone.utc), status='processing'))
        db.flush()
        db.add(WorkOrderModel(id=str(uuid4()), work_order_no=uuid4().hex, incident_id=hidden_post,
                              incident_round=1, task_type='primary', department_id=ids['b'],
                              status='pending', instructions='人工核查'))
    check = call('staff', 'GET', path + '/post-closure-check')
    assert check['stats']['incidents'] == 1 and check['stats']['recurrences'] == 1
    assert [entry['id'] for entry in check['items']] == [post_id]
    assert call('admin', 'GET', path + '/post-closure-check')['stats']['incidents'] == 2
    assert call('admin', 'GET', path)['rounds'] == detail['rounds']
    assert call('admin', 'GET', path)['status'] == 'closed'
    call('other', 'GET', path + '/post-closure-check', expected=403)
    with SessionLocal.begin() as db:
        order = db.query(WorkOrderModel).filter_by(incident_id=visible_id).one()
        order.status = 'returned'
    assert call('staff', 'GET', path + '/incidents?window=baseline&round_number=1')['total'] == 0
    assert call('staff', 'GET', path)['rounds'][0]['baseline']['incidents'] == 0
    # A pre-migration review has only aggregate data; do not reconstruct its
    # membership or claim to know historical measures.
    from app.models import InitiativeLegacyReviewModel
    legacy_id = str(uuid4())
    old_stats = {'start': (now - timedelta(days=2)).isoformat(), 'end': (now - timedelta(days=1)).isoformat(),
                 'incidents': 9, 'recurrences': 1, 'reports': 11}
    old_snapshot = {'baseline': old_stats, 'follow_up': old_stats, 'observed_at': now.isoformat(),
                    'metric_version': 'incident-occurrence-v1'}
    with SessionLocal.begin() as db:
        db.add(InitiativeModel(id=legacy_id, title='旧专项', category_id=ids['category'], place_key=place_key(location),
                               department_id=ids['a'], owner_user_id=ids['staff'],
                               baseline_start=now - timedelta(days=2), baseline_end=now - timedelta(days=1),
                               review_due_at=now, implemented_at=now - timedelta(days=1), measures='当前已知措施',
                               conclusion='旧复查结论', review_snapshot=old_snapshot, status='closed'))
        db.flush()
        db.add(InitiativeLegacyReviewModel(initiative_id=legacy_id, conclusion='旧复查结论', snapshot=old_snapshot))
    legacy_path = '/initiatives/' + legacy_id
    legacy_admin = call('admin', 'GET', legacy_path)
    legacy_staff = call('staff', 'GET', legacy_path)
    assert legacy_admin['legacy_history'] and legacy_admin['rounds'] == []
    assert legacy_admin['baseline']['incidents'] == 9
    assert legacy_staff['baseline'] is None and legacy_staff['legacy_review']['snapshot'] is None
    call('admin', 'GET', legacy_path + '/incidents?window=baseline', expected=409)
