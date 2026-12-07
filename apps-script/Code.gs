/**
 * House Plan & Render Comments — Google Apps Script Web App Backend
 *
 * Setup (one-time, ~1 minute):
 *   1. Open the "House Plan & Render Comments" Google Sheet.
 *   2. Click Extensions -> Apps Script.
 *   3. Replace the contents of Code.gs with this file and click Save.
 *   4. Click Deploy -> New deployment -> Type: Web app.
 *      - Execute as: Me
 *      - Who has access: Anyone
 *   5. Authorize when prompted, copy the Web App URL (ends in /exec),
 *      and paste it into comments-config.js in both house-floorplan and 3d-render.
 */

const SHEET_NAME = "Comments";
const PASSCODE = "jellybones";
const NOTIFY_EMAIL = ""; // Leave blank to notify your own Gmail, or set e.g. "you@gmail.com"

const SITE_URLS = {
  "floorplan": "https://mikegofficial.github.io/house-floorplan/",
  "3d-render": "https://mikegofficial.github.io/3d-render/",
};

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getCommentsSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    sheet.appendRow(["id", "created_at", "site", "target", "x", "y", "author", "body", "parent_id", "resolved"]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function rowToComment(row) {
  return {
    id: String(row[0] || ""),
    created_at: String(row[1] || ""),
    site: String(row[2] || ""),
    target: String(row[3] || ""),
    x: row[4] === "" || row[4] === null || row[4] === undefined ? null : Number(row[4]),
    y: row[5] === "" || row[5] === null || row[5] === undefined ? null : Number(row[5]),
    author: String(row[6] || "Guest"),
    body: String(row[7] || ""),
    parent_id: String(row[8] || ""),
    resolved: row[9] === true || String(row[9]).toUpperCase() === "TRUE",
  };
}

function doGet(e) {
  try {
    const params = (e && e.parameter) || {};
    if (PASSCODE && params.pass !== PASSCODE) {
      return jsonOut({ ok: false, error: "unauthorized" });
    }

    const sheet = getCommentsSheet();
    const values = sheet.getDataRange().getValues();
    const siteFilter = params.site || "";
    const comments = [];

    for (let i = 1; i < values.length; i++) {
      const row = values[i];
      if (!row[0]) continue;
      const c = rowToComment(row);
      if (siteFilter && c.site !== siteFilter) continue;
      comments.push(c);
    }

    return jsonOut({ ok: true, comments: comments });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : "{}";
    const payload = JSON.parse(raw);

    if (PASSCODE && payload.pass !== PASSCODE) {
      return jsonOut({ ok: false, error: "unauthorized" });
    }

    const sheet = getCommentsSheet();
    const action = payload.action || "create";

    if (action === "create" || action === "reply") {
      const id = payload.id || ("c_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6));
      const createdAt = payload.created_at || new Date().toISOString();
      const site = String(payload.site || "floorplan");
      const target = String(payload.target || "");
      const x = payload.x === null || payload.x === undefined || payload.x === "" ? "" : Number(payload.x);
      const y = payload.y === null || payload.y === undefined || payload.y === "" ? "" : Number(payload.y);
      const author = String(payload.author || "Guest").trim().slice(0, 40) || "Guest";
      const body = String(payload.body || "").trim().slice(0, 2000);
      const parentId = action === "reply" ? String(payload.parent_id || "") : "";

      if (!body) {
        return jsonOut({ ok: false, error: "empty_body" });
      }

      sheet.appendRow([id, createdAt, site, target, x, y, author, body, parentId, false]);

      const comment = {
        id: id,
        created_at: createdAt,
        site: site,
        target: target,
        x: x === "" ? null : x,
        y: y === "" ? null : y,
        author: author,
        body: body,
        parent_id: parentId,
        resolved: false,
      };

      sendNotificationEmail(comment, payload.target_label || target);
      return jsonOut({ ok: true, comment: comment });
    }

    if (action === "resolve") {
      const targetId = String(payload.id || "");
      const resolved = Boolean(payload.resolved);
      const values = sheet.getDataRange().getValues();
      for (let i = 1; i < values.length; i++) {
        if (String(values[i][0]) === targetId) {
          sheet.getRange(i + 1, 10).setValue(resolved);
          return jsonOut({ ok: true, id: targetId, resolved: resolved });
        }
      }
      return jsonOut({ ok: false, error: "not_found" });
    }

    if (action === "delete") {
      const targetId = String(payload.id || "");
      const values = sheet.getDataRange().getValues();
      let deleted = 0;
      for (let i = values.length - 1; i >= 1; i--) {
        if (String(values[i][0]) === targetId || String(values[i][8]) === targetId) {
          sheet.deleteRow(i + 1);
          deleted++;
        }
      }
      return jsonOut({ ok: true, deleted: deleted });
    }

    return jsonOut({ ok: false, error: "unknown_action" });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

function sendNotificationEmail(comment, targetLabel) {
  try {
    const recipient = NOTIFY_EMAIL || Session.getEffectiveUser().getEmail();
    if (!recipient) return;

    const isReply = Boolean(comment.parent_id);
    const siteName = comment.site === "3d-render" ? "3D / 2D Renders" : "House Floorplan";
    const subject = "[" + siteName + "] " + comment.author + (isReply ? " replied on " : " commented on ") + (targetLabel || comment.target);

    let link = SITE_URLS[comment.site] || "";
    if (comment.site === "3d-render" && comment.target) {
      link += "?view=render&render=" + encodeURIComponent(comment.target) + "&pass=" + encodeURIComponent(PASSCODE);
    } else if (comment.site === "floorplan" && comment.target) {
      link += "?sheet=" + encodeURIComponent(comment.target) + "&pass=" + encodeURIComponent(PASSCODE);
    }

    const lines = [
      comment.author + (isReply ? " replied:" : " left a new comment:"),
      "",
      '"' + comment.body + '"',
      "",
      "Location: " + siteName + " — " + (targetLabel || comment.target),
      link ? ("Open directly: " + link) : "",
      "Sheet: " + SpreadsheetApp.getActiveSpreadsheet().getUrl(),
    ].filter(Boolean);

    MailApp.sendEmail({
      to: recipient,
      subject: subject,
      body: lines.join("\n"),
    });
  } catch (err) {
    // Never fail a comment write if email quota/config has an issue
    console.error("Email notification error:", err);
  }
}
