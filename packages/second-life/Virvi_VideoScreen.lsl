// Virvi v2 — Second Life Video Screen Display Script (LIV-199)
// Drop this script into any prim whose media face shows a Virvi video screen.
// Set SCENE_ID and ELEMENT_ID from your Virvi dashboard (Spaces -> Video Screen).

string VIRVI_API  = "https://virvi.io";
string SCENE_ID   = ""; // Paste your Virvi Scene UUID
string ELEMENT_ID = ""; // Paste your Video element UUID or customId
integer MEDIA_FACE = 0;

string gCallbackUrl = "";
key gRegReq = NULL_KEY;
key gCfgReq = NULL_KEY;

applyVideoConfig(string body) {
    string enabled = llJsonGetValue(body, ["enabled"]);
    if (enabled == JSON_FALSE) {
        llClearPrimMedia(MEDIA_FACE);
        return;
    }
    string isLive = llJsonGetValue(body, ["isLive"]);
    string liveSrc = llJsonGetValue(body, ["liveSrc"]);
    string offImg = llJsonGetValue(body, ["offImageSrc"]);
    string mediaUrl = "";

    if (isLive == JSON_TRUE && liveSrc != JSON_INVALID && liveSrc != "") {
        mediaUrl = liveSrc;
    } else if (offImg != JSON_INVALID && offImg != "") {
        mediaUrl = offImg;
    }

    if (mediaUrl == "") {
        llClearPrimMedia(MEDIA_FACE);
        return;
    }

    llSetPrimMediaParams(MEDIA_FACE, [
        PRIM_MEDIA_AUTO_PLAY, TRUE,
        PRIM_MEDIA_CURRENT_URL, mediaUrl,
        PRIM_MEDIA_HOME_URL, mediaUrl,
        PRIM_MEDIA_AUTO_SCALE, TRUE,
        PRIM_MEDIA_PERMS_INTERACT, PRIM_MEDIA_PERM_NONE,
        PRIM_MEDIA_PERMS_CONTROL, PRIM_MEDIA_PERM_NONE
    ]);
}

registerCallback() {
    if (SCENE_ID == "" || ELEMENT_ID == "" || gCallbackUrl == "") return;
    string payload = llList2Json(JSON_OBJECT, [
        "sceneId", SCENE_ID,
        "platform", "second_life",
        "callbackUrl", gCallbackUrl,
        "elementId", ELEMENT_ID,
        "elementType", "video",
        "mode", "single",
        "region", llGetRegionName()
    ]);
    gRegReq = llHTTPRequest(VIRVI_API + "/hook/register", [
        HTTP_METHOD, "POST",
        HTTP_MIMETYPE, "application/json",
        HTTP_BODY_MAXLENGTH, 16384
    ], payload);
}

pollConfig() {
    if (SCENE_ID == "" || ELEMENT_ID == "") return;
    string url = VIRVI_API + "/hook/config?sceneId=" + llEscapeURL(SCENE_ID)
        + "&elementId=" + llEscapeURL(ELEMENT_ID) + "&elementType=video";
    gCfgReq = llHTTPRequest(url, [HTTP_METHOD, "GET", HTTP_BODY_MAXLENGTH, 16384], "");
}

default {
    state_entry() {
        llReleaseURL(gCallbackUrl);
        llRequestURL();
        llSetTimerEvent(240.0); // Re-register every 4 min (server timeout is 5 min)
    }

    on_rez(integer start_param) { llResetScript(); }

    changed(integer change) {
        if (change & (CHANGED_REGION | CHANGED_REGION_START | CHANGED_TELEPORT)) {
            llReleaseURL(gCallbackUrl);
            llRequestURL();
        }
    }

    timer() {
        if (gCallbackUrl != "") registerCallback();
        else llRequestURL();
    }

    http_request(key id, string method, string body) {
        if (method == URL_REQUEST_GRANTED) {
            gCallbackUrl = body;
            registerCallback();
            pollConfig();
        } else if (method == "POST") {
            llHTTPResponse(id, 200, "{\"ok\":true}");
            string ev = llJsonGetValue(body, ["event"]);
            if (ev == "preset_changed" || ev == "element_updated") {
                pollConfig();
            }
        } else {
            llHTTPResponse(id, 200, "{\"ok\":true}");
        }
    }

    http_response(key request_id, integer status, list metadata, string body) {
        if (status >= 200 && status < 300 && (request_id == gCfgReq || request_id == gRegReq)) {
            if (llJsonGetValue(body, ["id"]) != JSON_INVALID) {
                applyVideoConfig(body);
            }
        }
    }
}
