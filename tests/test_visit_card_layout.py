"""Meeting keepsakes retain confirmed evidence and remain safe to render."""
from __future__ import annotations

from copy import deepcopy
from datetime import datetime, timezone
from html.parser import HTMLParser

import pytest

from core.visit_card import build_visit_card_pages, render_visit_card_html, visit_theater_excerpt
from core.visit_theater import OPENING_TIMEOUT_REASON


def visit(log=None, **extra):
    value = {
        "id": "keepsake", "status": "completed", "created_at": 1793656800,
        "arrived_at": 1793657400, "ended_at": 1793660400,
        "local": {"id": "home:isla", "actor_id": "isla", "name": "艾拉"},
        "remote": {"id": "away:alice", "actor_id": "alice", "name": "爱丽丝"},
        "scene": {"place": "港湾茶室", "activity": "一起喝茶"},
        "log": [] if log is None else log,
    }
    value.update(extra)
    return value


def entries(pages):
    return [row for page in pages for row in page["entries"] if row["category"] != "route"]


def test_dialogue_intention_and_feelings_share_a_moment_but_results_remain_neutral():
    pages = build_visit_card_pages(visit([
        {"seq": 1, "actor_id": "home:isla", "kind": "arrival", "text": "双方接受邀请，开始相处。"},
        {"seq": 2, "actor_id": "home:isla", "kind": "say", "at": 1793657400, "text": "我去拿茶杯。"},
        {"seq": 3, "actor_id": "home:isla", "kind": "action_plan", "at": 1793657400.2, "text": "打算拿两只杯子。"},
        {"seq": 4, "actor_id": "home:isla", "kind": "experience", "at": 1793657400.3, "text": "听见她的笑声，放松了一点。"},
        {"seq": 5, "actor_id": "home:isla", "kind": "result", "text": "茶杯已经摆好。"},
        {"seq": 6, "actor_id": "away:alice", "kind": "future_checkpoint", "say": "旧字段也不能变成台词。"},
    ]))
    rows = entries(pages)
    assert [row["category"] for row in rows] == ["chronicle", "speech", "result", "chronicle"]
    assert rows[1]["speaker"] == "艾拉"
    assert [part["type"] for part in rows[1]["parts"]] == ["speech", "intent", "experience"]
    assert rows[-1]["parts"][0]["type"] == "chronicle"
    html = render_visit_card_html(pages[0])
    parser = _TreeParser()
    parser.feed(html)
    shared = [node for node in parser.sections if "shared" in node["classes"]]
    assert all("speaker" not in node["child_classes"] for node in shared)


def test_continuations_require_consecutive_confirmed_sources():
    logs = [
        {"seq": 1, "actor_id": "home:isla", "kind": "say", "at": 50, "text": "第一句。"},
        {"seq": 3, "actor_id": "home:isla", "kind": "experience", "at": 50, "text": "中间有缺行。"},
        {"seq": 4, "actor_id": "home:isla", "kind": "say", "at": 51, "text": "第二句。"},
        {"seq": 5, "actor_id": "home:isla", "kind": "action_plan", "at": 55, "text": "已过了几秒。"},
        {"seq": 6, "actor_id": "away:alice", "kind": "experience", "at": 55, "text": "这是另一个人的感受。"},
    ]
    assert len(entries(build_visit_card_pages(visit(logs)))) == 5


def test_stock_arrival_remains_a_neutral_milestone_without_system_wording():
    page = build_visit_card_pages(visit([{
        "seq": 1, "actor_id": "home:isla", "kind": "arrival", "text": "双方接受邀请，开始在东道主世界相处。",
    }]))[0]
    assert page["entries"][0]["tag"] == "相见"
    assert not page["entries"][0]["parts"]
    assert "双方接受邀请" not in render_visit_card_html(page)


def test_actor_ids_are_exact_and_same_names_are_disambiguated():
    local = {"id": "home:same", "actor_id": "same", "name": "爱丽丝"}
    remote = {"id": "away:same", "actor_id": "same", "name": "爱丽丝"}
    logs = [{"actor_id": actor, "kind": "say", "text": f"记录{index}"}
            for index, actor in enumerate(("home:same", "away:same", "same", "missing", ""))]
    logs[-1]["speaker"] = "爱丽丝"
    rows = entries(build_visit_card_pages(visit(logs, local=local, remote=remote)))
    assert [row["side"] for row in rows] == ["local", "remote", "unknown", "unknown", "unknown"]
    assert [row["speaker"] for row in rows[:2]] == ["本方 · 爱丽丝", "对方 · 爱丽丝"]
    assert rows[-1]["speaker"] == "来源未确认 · 爱丽丝"
    local.pop("id")
    raw = visit(logs[:2], local=local, remote=remote, role="host", host_id="home:same", guest_id="away:same")
    assert [row["side"] for row in entries(build_visit_card_pages(raw))] == ["local", "remote"]
    assert entries(build_visit_card_pages(visit(logs[:1], local="malformed")))[0]["side"] == "unknown"


def test_complete_transcript_and_route_stay_in_one_card_without_mutation():
    logs = [{"seq": index, "actor_id": "home:isla", "kind": "say", "text": f"片刻{index}：" + "记下这一天。" * 65}
            for index in range(1, 57)]
    source = visit(logs, outing={"route": [{"place": f"地点{i}", "activity": f"活动{i}"} for i in range(13)]})
    original = deepcopy(source)
    pages = build_visit_card_pages(source, max_page_height=120)
    assert len(pages) == 1
    assert source == original
    assert [row["seq"] for row in entries(pages)] == list(range(1, 57))
    assert [part["text"] for row in entries(pages) for part in row["parts"]] == [row["text"] for row in logs]
    assert [stop["place"] for page in pages for row in page["entries"] if row["category"] == "route"
            for stop in row["stops"]] == [f"地点{i}" for i in range(13)]
    assert pages[0]["page"] == pages[0]["pages"] == 1
    assert pages[0]["first"] and pages[0]["last"]
    html = render_visit_card_html(pages[0])
    assert "未完" not in html and "接着上一张" not in html and "page-number" not in html


def test_theater_compacts_bookkeeping_and_preserves_public_dialogue_turning_point_and_ending():
    source = visit([
        {"seq": 1, "actor_id": "away:alice", "kind": "say", "text": "谁先眨眼，谁洗杯子。"},
        {"seq": 2, "actor_id": "away:alice", "kind": "action_plan", "text": "准备按节奏睁眼。"},
        {"seq": 3, "actor_id": "home:isla", "kind": "experience", "text": "自己的感受只留在完整记录。"},
        {"seq": 4, "actor_id": "home:isla", "kind": "say", "text": "嗯，你数。"},
        {"seq": 5, "actor_id": "home:isla", "kind": "event", "text": "炉边的定时器响了一声。"},
        {"seq": 6, "actor_id": "home:isla", "kind": "result", "text": "杯子保持原样，胜负还没定。"},
        {"seq": 7, "actor_id": "home:isla", "kind": "say", "text": "我刚才眨了一下。杯子给我吧。"},
        {"seq": 8, "actor_id": "unknown", "kind": "say", "text": "无法确认是谁说的。"},
        {"seq": 9, "actor_id": "home:isla", "kind": "result", "text": "艾拉洗完杯子，把它倒扣在水槽边。"},
        {"seq": 10, "actor_id": "away:alice", "kind": "say", "text": "下次我们比谁先笑。"},
    ], end_reason="下次我们比谁先笑。", outing={"place": "厨房", "activity": "比赛眨眼",
        "route": [{"place": "厨房", "activity": "比赛眨眼"}]})
    original = deepcopy(source)
    page = build_visit_card_pages(source, compact=True)[0]
    texts = [part["text"] for row in page["entries"] for part in row["parts"]]
    assert page["theater"] and page["title"] == "厨房" and page["end_reason"] == ""
    assert texts == [source["log"][index]["text"] for index in (0, 3, 4, 6, 8, 9)]
    assert [row["text"] for row in visit_theater_excerpt(source)] == texts
    assert "相见小剧场" in render_visit_card_html(page)
    assert source == original
    assert "准备按节奏睁眼。" in render_visit_card_html(build_visit_card_pages(source)[0])


def test_oversized_legacy_paragraph_remains_whole_without_losing_characters():
    paragraph = "这一页很长。Mixed text, \n" * 900
    rows = entries(build_visit_card_pages(visit([{"kind": "say", "text": paragraph}])))
    assert len(rows) == 1
    assert rows[0]["parts"][0]["text"] == paragraph.strip()
    assert not rows[0]["continued"]


def test_short_play_keeps_words_that_the_other_character_chose():
    lines = [
        ("home:isla", "say", "我看看你的结尾。"),
        ("away:alice", "say", "太圆了，你帮我拧一下？"),
        ("home:isla", "say", "先写“想起来再还”。"),
        ("home:isla", "say", "试试“想起来再还，日子先欠着。真要团圆，利息另算。”"),
        ("home:isla", "milestone", "稿边多了两行试写。"),
        ("away:alice", "say", "留利息那句。"),
        ("home:isla", "milestone", "划掉上一句，稿边留下带赖账味的结尾。"),
        ("home:isla", "milestone", "爱丽丝停在那一行上。"),
        ("away:alice", "say", "行，今天写到这儿。"),
    ]
    rows = [{"seq": i, "actor_id": actor, "kind": kind, "text": text}
            for i, (actor, kind, text) in enumerate(lines, start=1)]
    picked = [row["text"] for row in visit_theater_excerpt(visit(rows))]
    assert picked.index(lines[3][2]) < picked.index(lines[5][2])
    assert picked[-1] == lines[-1][2]


def test_director_edition_keeps_both_sides_and_action_plan_is_not_a_result():
    rows = [
        {"seq": 1, "actor_id": "home:isla", "kind": "event", "text": "兔耳灯按不亮。"},
        {"seq": 2, "actor_id": "away:alice", "kind": "say", "text": "我塞回去，你来按。"},
        {"seq": 3, "actor_id": "home:isla", "kind": "action_plan", "text": "按住兔耳灯的开关。"},
        {"seq": 4, "actor_id": "home:isla", "kind": "say", "text": "……是反的。我认。"},
        {"seq": 5, "actor_id": "home:isla", "kind": "milestone", "text": "暖黄的光落在两只杯口。"},
        {"seq": 6, "actor_id": "away:alice", "kind": "say", "text": "你别让它再睡反了。"},
    ]
    source = visit(rows, theater_version=1, theater_edition={"title": "没睡对方向的灯", "rows": [2, 3, 4]})
    page = build_visit_card_pages(source, compact=True)[0]
    excerpt = visit_theater_excerpt(source)
    assert page["title"] == "没睡对方向的灯"
    assert [row["text"] for row in excerpt] == [row["text"] for row in rows]
    assert excerpt[2]["type"] == "intent"
    assert "艾拉当时的打算" in render_visit_card_html(page)


def test_unedited_play_keeps_the_change_that_sets_up_the_last_line():
    lines = [
        ("away:alice", "invitation", "我带了刚烤好的饼干。"),
        ("home:isla", "event", "茶几上放着沙漏和一张空白校验卡。"),
        ("home:isla", "say", "让你尝一块，只是一块。"),
        ("away:alice", "say", "翻沙漏吧，十分钟内只写一行。"),
        ("home:isla", "say", "饼干沙漏。你写，我来看。"),
        ("away:alice", "say", "写好了，第一行归我。"),
        ("home:isla", "say", "我写‘饼干还剩三块’。"),
        ("home:isla", "milestone", "校验卡上多了一行，细沙继续落下。"),
        ("away:alice", "say", "那我扣一块当遗产。"),
        ("home:isla", "say", "遗产等你临走再还。"),
        ("away:alice", "say", "钥匙留我这儿。"),
        ("home:isla", "say", "嗯……泡茶会掉渣。我改成‘饼干还剩两块半’。"),
        ("away:alice", "say", "行，两块半。沙漏没走完，我们就到这儿吧。"),
    ]
    rows = [{"seq": i, "actor_id": actor, "kind": kind, "text": words}
            for i, (actor, kind, words) in enumerate(lines, start=1)]
    picked = [row["text"] for row in visit_theater_excerpt(visit(rows, theater_version=1))]
    assert picked[-2:] == [row[2] for row in lines[-2:]]
    assert len(picked) <= 20


def test_unedited_play_keeps_the_confirmed_event_a_character_refers_to():
    lines = [
        ("away:alice", "invitation", "你先到就占个能看清钟面的位置。"),
        ("home:leaf", "say", "人家占个看得到钟面的位子，你过来。"),
        ("home:leaf", "event", "断钟钟面朝向广场，指针停着不动。"),
        ("away:alice", "say", "长针刚自己跳了一格，雾也薄了一层，你看得清就开口吧。"),
        ("home:leaf", "event", "广场角落的鸟飞走了。"),
        ("home:leaf", "event", "断钟的长针自己跳了一格，钟面上的雾薄了一层，针尖还在轻轻晃。"),
    ]
    rows = [{"seq": i, "actor_id": actor, "kind": kind, "text": text}
            for i, (actor, kind, text) in enumerate(lines, start=1)]
    source = visit(rows, theater_version=1, local={"id": "home:leaf", "name": "莉耶芙"})
    assert [row["text"] for row in visit_theater_excerpt(source)] == [row["text"] for row in rows if row["seq"] != 5]


def test_play_keeps_an_event_with_its_explicit_trigger_even_without_shared_words():
    host, guest = "home:isla", "away:alice"
    rows = [
        {"seq": 1, "actor_id": host, "kind": "event", "text": "店已经打烊了。"},
        {"seq": 2, "actor_id": guest, "kind": "say", "text": "你会教我怎么辨认那些歌吗？"},
        {"seq": 3, "actor_id": host, "kind": "action_plan", "text": "伸手拨动唱机侧面的开关。"},
        {"seq": 4, "actor_id": host, "kind": "event", "basis_seq": 3, "text": "柜台后传出一阵锣声。"},
        {"seq": 5, "actor_id": host, "kind": "say", "text": "这张唱片是我姐姐的。"},
    ]
    source = visit(rows, theater_version=1, theater_edition={"title": "打烊后的唱片", "rows": [1, 2, 5]})
    excerpt = visit_theater_excerpt(source)
    assert [row["text"] for row in excerpt] == [row["text"] for row in rows]
    assert [entry["type"] for entry in excerpt[2:4]] == ["intent", "chronicle"]


@pytest.mark.parametrize(("status", "reason", "host_answer", "expected"), [
    ("interrupted", "等待串门模型回应超时，这次联系结束", True, "相见中断 · 这一幕未完"),
    ("interrupted", OPENING_TIMEOUT_REASON, False, "相见到时 · 话还没接上"),
    ("expired", "", True, "相见到时 · 这一幕未完"),
    ("completed", "这回先到这里", False, "相见到时 · 话还没接上"),
    ("completed", "这回先到这里", True, "相处已结束"),
])
def test_short_play_closure_distinguishes_interruption_and_unanswered_opening(status, reason, host_answer, expected):
    host, guest = "home:isla", "away:alice"
    arrived = 1793657400
    say = [
        {"seq": 1, "actor_id": host, "kind": "say", "at": arrived - 10, "text": "到店再讲。"},
        {"seq": 2, "actor_id": guest, "kind": "say", "at": arrived + 10, "text": "我一直忘了跟你说。"},
        {"seq": 3, "actor_id": "unknown", "kind": "say", "at": arrived + 20, "text": "没有来源。"},
    ]
    if host_answer:
        say.append({"seq": 4, "actor_id": host, "kind": "say", "at": arrived + 120, "text": "我在听。"})
    source = visit(say, theater_version=1, host_id=host, guest_id=guest, status=status,
                   ended_at=arrived + 30 * 60, end_reason=reason)
    card = build_visit_card_pages(source, compact=True)[0]
    assert card["status"] == expected
    assert expected in render_visit_card_html(card)
    assert [row["text"] for row in visit_theater_excerpt(source)] == [
        row["text"] for row in say if row["actor_id"] != "unknown"]


def test_arrival_reply_recorded_after_arrival_does_not_count_as_a_play_turn():
    host, guest = "home:alice", "away:leaf"
    arrived = 1793657400
    source = visit([
        {"seq": 1, "actor_id": guest, "kind": "invitation", "at": arrived - 40, "text": "能过来吗？"},
        {"seq": 2, "actor_id": host, "kind": "say", "at": arrived + .01, "text": "进来吧。"},
        {"seq": 3, "actor_id": guest, "kind": "say", "at": arrived + 80, "text": "齿轮停在这儿了。"},
    ], theater_version=1, host_id=host, guest_id=guest, turns={host: 0, guest: 1},
        local={"id": host, "actor_id": "alice", "name": "爱丽丝"},
        remote={"id": guest, "actor_id": "leaf", "name": "莉耶芙"},
        arrived_at=arrived, ended_at=arrived + 1800, end_reason="这回先到这里")
    card = build_visit_card_pages(source, compact=True)[0]
    assert card["status"] == "相见到时 · 话还没接上"
    assert "进来吧。" in render_visit_card_html(card)


def test_finished_edition_preserves_invitation_choice_reply_and_actual_result():
    lines = [
        ("away:alice", "invitation", "我带了蜜红豆，能去找你吗？"),
        ("home:isla", "say", "我本来就在等水开，来吧。"),
        ("home:isla", "event", "热气把杯盖顶起了一条缝。"),
        ("away:alice", "say", "先吃咸的，我把甜的留到最后。"),
        ("home:isla", "say", "好，去阳台，那里风小。"),
        ("home:isla", "action_plan", "把海苔放进托盘，端到阳台。"),
        ("away:alice", "say", "我把蜜红豆也拿上。"),
        ("home:isla", "activity", "在阳台分海苔和蜜红豆"),
        ("home:isla", "milestone", "托盘落在矮桌上，两只茶杯还冒着汽，海苔袋没拆。"),
        ("away:alice", "say", "甜的留到最后，谁偷吃谁请下一壶。"),
    ]
    rows = [{"seq": i, "actor_id": actor, "kind": kind, "text": words}
            for i, (actor, kind, words) in enumerate(lines, start=1)]
    source = visit(rows, theater_version=1, outing={"place": "香草阳台", "activity": lines[7][2],
                                                   "route": [{"place": "香草阳台", "activity": lines[7][2]}]},
                   theater_edition={"title": "甜的留到最后", "rows": [3, 4, 9, 10]})
    excerpt = visit_theater_excerpt(source)
    assert [row["text"] for row in excerpt] == [row["text"] for row in rows if row["seq"] not in {6, 8}]
    assert excerpt[0]["name"] == "爱丽丝"
    assert excerpt[-2]["type"] == "result"
    html = render_visit_card_html(build_visit_card_pages(source, compact=True)[0])
    assert html.index(lines[0][2]) < html.index(lines[6][2]) < html.index(lines[-1][2])


def test_scene_with_unresolved_action_keeps_the_last_authored_line():
    rows = [
        {"seq": 1, "actor_id": "away:alice", "kind": "invitation", "text": "想来借个插座。"},
        {"seq": 2, "actor_id": "home:isla", "kind": "say", "text": "过来吧。"},
        {"seq": 3, "actor_id": "home:isla", "kind": "event", "text": "电线绕在杯把上。"},
        {"seq": 4, "actor_id": "home:isla", "kind": "action_plan", "text": "把线从杯把上解开。"},
        {"seq": 5, "actor_id": "away:alice", "kind": "say", "text": "先别碰那杯茶，我得走了。"},
    ]
    source = visit(rows, theater_version=1, theater_edition={"title": "一圈电线", "rows": [2, 3, 5]})
    excerpt = visit_theater_excerpt(source)
    assert [row["text"] for row in excerpt] == [row["text"] for row in rows if row["kind"] != "action_plan"]
    assert excerpt[-1]["type"] == "speech"
    assert excerpt[-1]["name"] == "爱丽丝"
    html = render_visit_card_html(build_visit_card_pages(source, compact=True)[0])
    assert rows[-1]["text"] in html
    assert rows[3]["text"] not in html
    assert rows[3]["text"] in render_visit_card_html(build_visit_card_pages(source)[0])


def test_short_play_prefers_a_conversational_exchange_to_repeated_physical_plans():
    host, guest = "home:isla", "away:alice"
    lines = [
        (guest, "invitation", "我想来给你讲那个没舍得看完的电影。"),
        (host, "say", "来吧，我也有件事想说。"),
        (host, "event", "窗外起了雨，送报的自行车停在路口。"),
        (host, "action_plan", "往茶杯里倒水"),
        (guest, "say", "我记得他每天写一封信，可最后一封没寄出去。"),
        (host, "action_plan", "把茶杯挪到桌子左边"),
        (host, "say", "我也写过一封。不是怕收到回信，我怕她不回，我就继续等。"),
        (guest, "action_plan", "把杯柄转到另一边"),
        (guest, "say", "那就别寄给她。下次带来，我读给你听。"),
        (host, "action_plan", "把茶杯重新摆齐"),
        (host, "milestone", "杯子里的水还热着。"),
        (guest, "say", "我先回了。电影我会看完，信你自己决定。"),
    ]
    rows = [{"seq": i, "actor_id": actor, "kind": kind, "text": words}
            for i, (actor, kind, words) in enumerate(lines, start=1)]
    source = visit(rows, theater_version=1, theater_edition={"title": "没寄出的信", "rows": [4, 5, 6, 8, 10, 11]})
    excerpt = visit_theater_excerpt(source)
    assert [row["text"] for row in excerpt if row["type"] == "speech"] == [lines[i - 1][2] for i in (1, 2, 5, 7, 9, 12)]
    assert sum(row["type"] == "intent" for row in excerpt) <= 1
    assert excerpt[-1]["text"] == lines[-1][2]


def test_long_play_keeps_both_verified_farewells_even_when_the_editor_did_not_see_them():
    host, guest = "home:isla", "away:alice"
    rows = [{"seq": 1, "actor_id": guest, "kind": "invitation", "text": "能去你的工作间吗？"}]
    rows.extend({"seq": index, "actor_id": host if index % 2 == 0 else guest, "kind": "say",
                 "text": f"还在看这张纸，已经试了第{index}次。"} for index in range(2, 38))
    rows += [
        {"seq": 38, "actor_id": host, "kind": "milestone", "text": "两张纸都卡进了相框。"},
        {"seq": 39, "actor_id": host, "kind": "say", "at": 1793660400, "text": "相框就留在这里，等你下次来。"},
        {"seq": 40, "actor_id": guest, "kind": "say", "at": 1793660401, "text": "我走了，下一张会带蓝色的。"},
    ]
    source = visit(rows, theater_version=1, host_id=host, guest_id=guest,
                   theater_edition={"title": "相框", "rows": list(range(2, 14))},
                   departure_farewells={row["actor_id"]: {**row, "log_seq": row["seq"]} for row in rows[-2:]})
    excerpt = visit_theater_excerpt(source)
    assert 13 < len(excerpt) <= 20
    assert excerpt[0]["text"] == rows[0]["text"]
    assert [row["text"] for row in excerpt[-3:]] == [row["text"] for row in rows[-3:]]
    assert [row["name"] for row in excerpt[-2:]] == ["艾拉", "爱丽丝"]
    assert len(text := "".join(row["text"] for row in excerpt)) <= 1600 and text


def test_ongoing_and_unaccepted_offers_cannot_be_presented_as_a_shared_trip():
    assert build_visit_card_pages(visit(status="active")) == []
    assert build_visit_card_pages(visit(status=["completed"])) == []
    declined = visit(status="declined", arrived_at=0,
                     outing_offer={"place": "还没去过的海边", "activity": "等待确认的散步"})
    page = build_visit_card_pages(declined)[0]
    assert page["title"] == "一次约见的记录"
    assert not page["activity"]
    assert "还没去过" not in render_visit_card_html(page)
    assert "没有留下逐句经过" in render_visit_card_html(page)


def test_world_timezone_and_arrival_date_are_explicit():
    at = datetime(2026, 11, 4, 23, 30, tzinfo=timezone.utc).timestamp()
    page = build_visit_card_pages(visit(arrived_at=at, ended_at=at + 3600), timezone="Asia/Shanghai")[0]
    assert page["date"] == "2026.11.05"
    assert page["interval"] == "07:30 — 08:30"
    assert page["duration"] == "1 小时 0 分钟"
    invalid = build_visit_card_pages(visit(arrived_at=float("nan"), ended_at=True), timezone="invalid/zone")[0]
    assert invalid["date"] == "日期未记"
    assert invalid["end_time"] == ""


class _TreeParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = []
        self.sections = []
        self.section = None

    def handle_starttag(self, tag, attrs):
        self.tags.append(tag)
        classes = dict(attrs).get("class", "").split()
        if tag == "section" and "entry" in classes:
            self.section = {"classes": classes, "child_classes": []}
            self.sections.append(self.section)
        elif self.section:
            self.section["child_classes"].extend(classes)

    def handle_endtag(self, tag):
        if tag == "section":
            self.section = None


def test_all_record_text_is_escaped_and_never_compiled_as_a_template():
    attack = '<img src="https://bad.example/a" onerror="window.injected=true"><script>alert(1)</script>{{ 7*7 }}'
    source = visit([{"kind": 'other" onmouseover="alert(1)', "text": attack}],
                   local={"name": attack}, scene={"place": attack, "activity": attack}, end_reason=attack,
                   outing={"route": [{"place": attack, "activity": attack}]})
    html = render_visit_card_html(build_visit_card_pages(source)[0])
    parser = _TreeParser()
    parser.feed(html)
    assert not {"img", "script", "a", "link", "iframe"}.intersection(parser.tags)
    assert "&lt;img" in html and "&lt;script&gt;" in html
    assert "{{ 7*7 }}" in html
    assert "onmouseover" not in " ".join(parser.sections[0]["classes"])


def test_real_browser_layout_wraps_long_tokens_and_retains_full_page():
    playwright = pytest.importorskip("playwright.sync_api")
    page_data = build_visit_card_pages(visit([
        {"seq": 1, "actor_id": "home:isla", "kind": "say", "text": "这是很长的链接：" + "abcdefghijklmnopqrstuvwxyz" * 20},
        {"seq": 2, "actor_id": "away:alice", "kind": "say", "text": "把这一天好好留在这里。"},
    ]))[0]
    with playwright.sync_playwright() as runtime:
        try:
            browser = runtime.chromium.launch(headless=True)
        except playwright.Error as exc:
            if "Executable doesn't exist" in str(exc):
                pytest.skip("Install Chromium for browser layout verification")
            raise
        try:
            page = browser.new_page(viewport={"width": 900, "height": 1000})
            requests = []
            page.on("request", lambda request: requests.append(request.url))
            page.set_content(render_visit_card_html(page_data))
            assert page.locator("body").evaluate("node => node.scrollWidth") == 900
            assert page.locator(".card").bounding_box()["width"] == 900
            assert page.locator(".speech").count() == 2
            assert page.locator(".ending").bounding_box()["y"] > page.locator(".entry").last.bounding_box()["y"]
            assert not requests
        finally:
            browser.close()


def test_real_browser_activity_is_compact_and_long_card_keeps_one_paper_theme():
    playwright = pytest.importorskip("playwright.sync_api")
    logs = [
        {"seq": 1, "kind": "arrival", "text": "双方接受邀请，开始在东道主世界相处。"},
        {"seq": 2, "kind": "activity", "text": "喝热红茶搭配茶点闲聊"},
        {"seq": 3, "kind": "event", "text": "窗外的雨声渐渐小了。"},
        {"seq": 4, "kind": "result", "text": "两个人已经把茶点吃完。"},
    ]
    logs += [{"seq": index, "actor_id": "home:isla" if index % 2 else "away:alice",
              "kind": "say", "at": 1793657400 + index * 30,
              "text": f"第{index}个片刻。" + "还想再陪你坐一会儿，听听窗外的雨声。" * 3}
             for index in range(5, 85)]
    cards = build_visit_card_pages(visit(logs))
    assert len(cards) == 1
    with playwright.sync_playwright() as runtime:
        try:
            browser = runtime.chromium.launch(headless=True)
        except playwright.Error as exc:
            if "Executable doesn't exist" in str(exc):
                pytest.skip("Install Chromium for browser layout verification")
            raise
        try:
            page = browser.new_page(viewport={"width": 900, "height": 1000})
            page.set_content(render_visit_card_html(cards[0]))
            activity = page.locator(".kind-activity .entry-body")
            assert activity.bounding_box()["height"] < 150
            assert page.locator(".kind-activity").evaluate("node => getComputedStyle(node).whiteSpace") == "normal"
            assert page.locator(".kind-result").evaluate("node => getComputedStyle(node).fontSize") == "16px"
            assert page.locator(".entry").count() == len(logs)
            assert page.locator(".card").bounding_box()["height"] > 5200
            assert page.locator(".cover").evaluate("node => getComputedStyle(node, '::before').backgroundImage").startswith("repeating-conic-gradient")
            assert page.locator(".watch").is_visible()
            assert page.locator(".part.speech").first.evaluate("node => getComputedStyle(node).fontSize") == "25px"
            last_entry = page.locator(".entry").last.bounding_box()
            ending = page.locator(".ending").bounding_box()
            card = page.locator(".card").bounding_box()
            assert ending["y"] >= last_entry["y"] + last_entry["height"]
            assert ending["y"] + ending["height"] <= card["height"]
            assert page.locator("body").evaluate("node => node.scrollWidth") == 900
            page.set_viewport_size({"width": 390, "height": 840})
            assert page.locator("body").evaluate("node => node.scrollWidth") == 390
            assert not page.locator(".watch").is_visible()
            assert not page.locator(".continued-note,.page-number,.folio").count()
        finally:
            browser.close()
