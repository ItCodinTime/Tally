"""Readable PDF rendering of a Tally evidence manifest."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from mechus.estates import store

log = logging.getLogger(__name__)


def _text(value: Any) -> str:
    value = str(value or "")
    for old, new in {
        "\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-",
        "\u2014": "-", "\u2022": "-", "\u2026": "...", "\u00b7": "-", "\u2192": "->",
    }.items():
        value = value.replace(old, new)
    return value.encode("latin-1", "replace").decode("latin-1")


def _iso_text(ts: Any) -> str:
    try:
        from datetime import UTC, datetime

        return datetime.fromtimestamp(float(ts), UTC).strftime("%Y-%m-%d %H:%M UTC")
    except (TypeError, ValueError, OSError):
        return str(ts or "")


def _when(value: Any) -> str:
    """ISO-8601 (as stored in the manifest) to a readable UTC time."""
    text = str(value or "")
    if not text:
        return ""
    try:
        from datetime import UTC, datetime

        parsed = datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone(UTC)
        return f"{parsed:%B} {parsed.day}, {parsed:%Y} at {parsed:%H:%M} UTC"
    except ValueError:
        return text


_SIGNING_LABELS = {
    "hmac-sha256": "HMAC-SHA256 integrity seal (operator key)",
    "unsigned": "Not signed (no signing key configured)",
    "not finalized": "Not finalized",
}


def filename(manifest: dict[str, Any], version: int | None = None) -> str:
    record = manifest.get("record") or {}
    prop = manifest.get("property") or {}
    kind = str(record.get("kind") or "condition").replace("_", "-")
    unit = "-".join(str(prop.get("name") or "unit").split())
    safe = "".join(c for c in unit if c.isalnum() or c in "-_")[:60] or "unit"
    suffix = f"-v{version}" if version else "-draft"
    return f"tally-{kind}-{safe}{suffix}.pdf"


def render(manifest: dict[str, Any], *, version: int | None = None,
           manifest_sha256: str = "", signing: str = "unsigned",
           addendum_responses: dict[str, Any] | None = None) -> bytes:
    from fpdf import FPDF

    class EvidencePDF(FPDF):
        def footer(self) -> None:
            self.set_y(-12)
            self.set_font("Helvetica", "", 7.5)
            self.set_text_color(100, 108, 116)
            label = f"Tally evidence report | {record_id} | Page {self.page_no()}/{{nb}}"
            self.cell(0, 5, _text(label), align="C")

    navy = (27, 48, 71)
    blue = (45, 93, 138)
    muted = (91, 102, 113)
    line = (218, 223, 228)
    pale = (242, 245, 248)
    red = (166, 54, 44)
    green = (50, 116, 75)

    record = manifest.get("record") or {}
    prop = manifest.get("property") or {}
    occupancy = manifest.get("occupancy") or {}
    totals = manifest.get("totals") or {}
    attestation = manifest.get("attestation") or {}
    record_id = str(record.get("inspection_id") or "unknown")
    findings = list(manifest.get("findings") or [])
    dismissed = list(manifest.get("dismissed_findings") or [])
    status = "FINALIZED RECORD" if version else "DRAFT - NOT FINALIZED"

    pdf = EvidencePDF(format="Letter")
    pdf.alias_nb_pages()
    pdf.set_auto_page_break(True, margin=18)
    pdf.set_margins(17, 15, 17)
    pdf.set_title(_text(f"Tally evidence report - {prop.get('name') or record_id}"))
    pdf.set_author("Tally")
    pdf.set_subject("Property condition inspection evidence report")
    pdf.add_page()
    width = pdf.w - 34

    def room_for(height: float) -> None:
        if pdf.get_y() + height > pdf.h - 19:
            pdf.add_page()

    def heading(title: str, subtitle: str = "", keep_with: float = 12) -> None:
        # Keep the heading on the same page as the start of its content.
        room_for(16 + (6 if subtitle else 0) + keep_with)
        pdf.ln(4)
        pdf.set_text_color(*navy)
        pdf.set_font("Helvetica", "B", 13)
        pdf.cell(0, 7, _text(title), new_x="LMARGIN", new_y="NEXT")
        if subtitle:
            pdf.set_font("Helvetica", "", 8.5)
            pdf.set_text_color(*muted)
            pdf.multi_cell(0, 4.5, _text(subtitle), new_x="LMARGIN", new_y="NEXT")
        pdf.set_draw_color(*line)
        pdf.line(17, pdf.get_y() + 1, pdf.w - 17, pdf.get_y() + 1)
        pdf.ln(4)

    def paragraph(value: Any, *, size: float = 9.5, color: tuple[int, int, int] = navy) -> None:
        pdf.set_font("Helvetica", "", size)
        pdf.set_text_color(*color)
        pdf.multi_cell(0, 5, _text(value), new_x="LMARGIN", new_y="NEXT")

    def key_value(label: str, value: Any) -> None:
        room_for(7)
        y = pdf.get_y()
        pdf.set_font("Helvetica", "B", 8.5)
        pdf.set_text_color(*muted)
        pdf.cell(42, 5, _text(label))
        pdf.set_xy(59, y)
        pdf.set_font("Helvetica", "", 9)
        pdf.set_text_color(*navy)
        pdf.multi_cell(width - 42, 5, _text(value), new_x="LMARGIN", new_y="NEXT")

    def evidence_image(name: str, x: float, y: float, w: float, h: float) -> None:
        path = store.resolve_asset(record_id, "evidence", name) if name else None
        if path:
            try:
                pdf.image(str(path), x=x, y=y, w=w, h=h, keep_aspect_ratio=True)
                return
            except Exception as exc:  # noqa: BLE001
                log.warning("evidence PDF image failed %s: %s", name, exc)
        pdf.set_fill_color(*pale)
        pdf.rect(x, y, w, h, style="F")
        pdf.set_xy(x, y + h / 2 - 2)
        pdf.set_font("Helvetica", "", 7.5)
        pdf.set_text_color(*muted)
        pdf.cell(w, 4, "Evidence image unavailable", align="C")

    # Cover/header
    logo = Path(__file__).resolve().parent.parent / "static" / "img" / "tally-logo.svg"
    # fpdf's SVG support differs across versions, so the wordmark is rendered as text.
    pdf.set_font("Helvetica", "B", 16)
    pdf.set_text_color(*navy)
    pdf.cell(0, 8, "TALLY", new_x="LMARGIN", new_y="NEXT")
    pdf.set_draw_color(*blue)
    pdf.set_line_width(0.8)
    pdf.line(17, pdf.get_y() + 1, pdf.w - 17, pdf.get_y() + 1)
    pdf.ln(8)
    pdf.set_font("Helvetica", "B", 22)
    pdf.set_text_color(*navy)
    pdf.multi_cell(0, 10, _text("Property condition evidence report"), new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "", 11)
    pdf.set_text_color(*muted)
    pdf.multi_cell(0, 6, _text("Move-in / move-out condition documentation and review record"), new_x="LMARGIN", new_y="NEXT")
    pdf.ln(4)
    pdf.set_fill_color(*(green if version else red))
    pdf.set_text_color(255, 255, 255)
    pdf.set_font("Helvetica", "B", 9)
    pdf.cell(pdf.get_string_width(status) + 10, 7, status, fill=True, align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(6)
    key_value("Property", prop.get("name") or "")
    key_value("Address", " - ".join(x for x in [prop.get("address"), prop.get("unit") and f"Unit {prop.get('unit')}"] if x))
    key_value("Resident", occupancy.get("resident_name") or "Not recorded")
    key_value("Occupancy", " - ".join(x for x in [occupancy.get("academic_term"), occupancy.get("space_label"), occupancy.get("bed_label")] if x) or "Not recorded")
    key_value("Inspection", str(record.get("kind") or "").replace("_", "-").title())
    key_value("Processed", _when(record.get("processed_at")) or "Not recorded")
    key_value("Record ID", record_id)
    key_value("Record revision", record.get("record_revision"))
    key_value("Report version", version or "Draft")
    if manifest_sha256:
        key_value("Manifest SHA-256", manifest_sha256)
    key_value("Integrity signing", _SIGNING_LABELS.get(signing, signing))

    heading("Executive summary")
    paragraph(manifest.get("summary") or "No narrative summary was recorded.", size=10.5)
    pdf.ln(3)
    stats = [
        (len(findings), "included findings"),
        (int(totals.get("pending_review") or 0), "pending review"),
        (int(totals.get("chargeable_low") or 0), "estimated low"),
        (int(totals.get("chargeable_high") or 0), "estimated high"),
    ]
    y = pdf.get_y()
    col = width / 4
    for index, (value, label) in enumerate(stats):
        x = 17 + index * col
        pdf.set_fill_color(*pale)
        pdf.rect(x, y, col - 2, 18, style="F")
        pdf.set_xy(x + 3, y + 2)
        pdf.set_font("Helvetica", "B", 13)
        pdf.set_text_color(*navy)
        shown = f"${value:,}" if "estimated" in label else str(value)
        pdf.cell(col - 6, 7, shown)
        pdf.set_xy(x + 3, y + 10)
        pdf.set_font("Helvetica", "", 7.5)
        pdf.set_text_color(*muted)
        pdf.cell(col - 6, 4, label)
    pdf.set_y(y + 22)

    first_has_image = bool(findings) and any(
        isinstance(findings[0].get(side), dict) and findings[0][side].get("image") for side in ("before", "after"))
    heading("Findings", "Included findings are human-confirmed or otherwise not dismissed. Each carries a stable finding ID.",
            keep_with=48 if first_has_image else 28)
    if not findings:
        paragraph("No included findings were recorded.", color=muted)
    for index, finding in enumerate(findings, 1):
        before = finding.get("before") if isinstance(finding.get("before"), dict) else {}
        after = finding.get("after") if isinstance(finding.get("after"), dict) else {}
        has_before = bool(before.get("image"))
        image_count = 2 if has_before and after.get("image") else 1
        # Image rows are 36mm tall; text-only findings take what their text needs.
        height = 40 if (before.get("image") or after.get("image")) else 18
        room_for(height + 8)
        y = pdf.get_y()
        image_w = 48 if image_count == 1 else 36
        image_h = 36
        x_text = 17
        if before.get("image"):
            evidence_image(str(before.get("image")), 17, y, image_w, image_h)
            x_text = 17 + image_w + 4
        if after.get("image"):
            x = 17 + (image_w + 3 if before.get("image") else 0)
            evidence_image(str(after.get("image")), x, y, image_w, image_h)
            x_text = x + image_w + 4
        pdf.set_xy(x_text, y)
        pdf.set_font("Helvetica", "B", 10)
        pdf.set_text_color(*navy)
        title = f"{index}. {finding.get('room') or 'Area'} - {finding.get('item') or finding.get('category') or 'Finding'}"
        pdf.multi_cell(pdf.w - 17 - x_text, 5, _text(title), new_x="LEFT", new_y="NEXT")
        pdf.set_x(x_text)
        pdf.set_font("Helvetica", "", 8.5)
        pdf.set_text_color(*navy)
        pdf.multi_cell(pdf.w - 17 - x_text, 4.5, _text(finding.get("description") or ""), new_x="LEFT", new_y="NEXT")
        pdf.set_x(x_text)
        pdf.set_font("Helvetica", "", 7.5)
        pdf.set_text_color(*muted)
        cost = finding.get("cost") or {}
        cost_text = f"${int(cost.get('low') or 0):,}-${int(cost.get('high') or 0):,}" if cost.get("chargeable") else "not chargeable"
        details = (
            f"ID {finding.get('id')} | {str(finding.get('category') or '').replace('_', ' ')} | "
            f"{finding.get('severity') or 'unspecified'} | review: {finding.get('review') or 'pending'} | {cost_text}"
        )
        pdf.multi_cell(pdf.w - 17 - x_text, 4, _text(details), new_x="LEFT", new_y="NEXT")
        pdf.set_y(max(pdf.get_y(), y + height))
        pdf.set_draw_color(*line)
        pdf.line(17, pdf.get_y(), pdf.w - 17, pdf.get_y())
        pdf.ln(4)

    heading("Coverage and limitations")
    rooms = manifest.get("coverage") or []
    paragraph(", ".join(str(r.get("label") or "Unnamed area") for r in rooms) or "No room coverage was recorded.")
    for warning in manifest.get("warnings") or []:
        paragraph(f"Warning: {warning}", color=red)
    method = manifest.get("method") or {}
    paragraph(method.get("description") or "", size=8.5, color=muted)
    paragraph(
        "Automated findings are review aids, not measurements or expert conclusions. Cost ranges are estimates and do not by "
        "themselves establish financial responsibility, legal liability, or admissibility.",
        size=8.5, color=muted,
    )

    responses = manifest.get("resident_responses") or {}
    heading("Resident responses")
    if responses:
        for finding_id, response in responses.items():
            paragraph(
                f"Finding {finding_id}: {response.get('response') or 'response'} at {_iso_text(response.get('at'))}"
                + (f" - {response.get('note')}" if response.get("note") else ""),
                size=9,
            )
    else:
        paragraph("No resident acknowledgments or disputes were recorded in this report revision.", color=muted)
    if addendum_responses:
        heading(
            "Addendum: resident responses received after finalization",
            "Not part of the signed manifest above. Shown so the resident's position is never omitted from this document.",
        )
        for finding_id, response in addendum_responses.items():
            who = response.get("respondent_name") or "Resident"
            identity = str(response.get("identity_status") or "unverified").replace("_", " ")
            paragraph(
                f"Finding {finding_id}: {response.get('response') or 'response'} by {who} ({identity}) at "
                f"{_iso_text(response.get('at'))}" + (f" - {response.get('note')}" if response.get("note") else ""),
                size=9,
            )

    heading("Evidence integrity", "SHA-256 identifiers are calculated over exact file bytes; retain the originals with this report.")
    for source in manifest.get("source_records") or []:
        key_value("Source inspection", source.get("inspection_id"))
        for item in source.get("media") or []:
            room_for(15)
            paragraph(f"{item.get('name')} | {item.get('kind')} | {item.get('size_bytes')} bytes | {item.get('status')}", size=8)
            paragraph(item.get("sha256") or "No hash", size=7, color=muted)
    for item in manifest.get("evidence_files") or []:
        room_for(14)
        paragraph(f"Derived evidence: {item.get('name')} | {item.get('status')}", size=8)
        paragraph(item.get("sha256") or "No hash", size=7, color=muted)

    heading("Review attestation")
    if attestation:
        paragraph(attestation.get("statement") or "")
        key_value("Records custodian", attestation.get("custodian_name") or "")
        key_value("Title / role", attestation.get("custodian_title") or "")
        key_value("Attested", _when(attestation.get("attested_at")))
        if attestation.get("notes"):
            key_value("Notes", attestation.get("notes"))
    else:
        paragraph("This draft has not been attested or finalized by a records custodian.", color=red)

    if dismissed:
        heading("Appendix: dismissed findings")
        paragraph("These automated proposals were retained in the record but excluded from report totals.", color=muted)
        for finding in dismissed:
            paragraph(
                f"{finding.get('id')} | {finding.get('room') or 'Area'} | {finding.get('description') or ''}",
                size=8.5,
            )

    heading("Record notice")
    paragraph(
        "This report is a business record generated from the accompanying electronic evidence. Keep the manifest and original "
        "files together. Whether a court, agency, insurer, housing provider, or other decision-maker accepts the record depends "
        "on applicable law, procedure, foundation testimony, relevance, and other circumstances.",
        size=8.5, color=muted,
    )
    return bytes(pdf.output())
