from ..errors import BusinessError


def require_supplement_submitted(ticket) -> None:
    if ticket.collaboration_status == "awaiting_citizen":
        raise BusinessError("SUPPLEMENT_PENDING", "市民尚未提交补充材料，请等待后再受理或派发", 409)
