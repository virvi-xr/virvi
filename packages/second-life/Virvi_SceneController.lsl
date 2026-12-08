// Virvi v2 — Second Life Scene Controller Script (LIV-199)
// Registers one scene-wide callback and broadcasts compact video/image updates
// to linked child prims via llMessageLinked (LINK_SET, 7001, elementJson, elementId).

string VIRVI_API = "https://virvi.io";
string SCENE_ID  = ""; // Paste your Virvi Scene UUID

integer VIRVI_LINK_MSG = 7001;
string gCallbackUrl = "";
key gRegReq = NULL_KEY;
key gSceneReq = NULL_KEY;

dispatchSceneJson(string body) {
    string videosJson = llJsonGetValue(body, ["videos"]);
    if (videosJson != JSON_INVALID) {
        list vids = llJson2List(videosJson);
        integer i;
        integer n = llGetListLength(vids);
        for (i = 0; i < n; ++i) {
            string item = llList2String(vids, i);
            string id = llJsonGetValue(item, ["id"]);
            if (id != JSON_INVALID) llMessageLinked(LINK_SET, VIRVI_LINK_MSG, item, (key)id);
        }
    }
    string imagesJson = llJsonGetValue(body, ["images"]);
    if (imagesJson != JSON_INVALID) {
        list imgs = llJson2List(imagesJson);
        integer j;
        integer m = llGetListLength(imgs);
        for (j = 0; j < m; ++j) {
            string item2 = llList2String(imgs, j);
            string id2 = llJsonGetValue(item2, ["id"]);
            if (id2 != JSON_INVALID) llMessageLinked(LINK_SET, VIRVI_LINK_MSG, item2, (key)id2);
        }
    }
}

registerCallback() {
    if (SCENE_ID == "" || gCallbackUrl == "") return;
    string payload = llList2Json(JSON_OBJECT, [
        "sceneId", SCENE_ID,
        "platform", "second_life",
        "callbackUrl", gCallbackUrl,
        "mode", "scene",
        "region", llGetRegionName()
    ]);
    gRegReq = llHTTPRequest(VIRVI_API + "/hook/register", [
        HTTP_METHOD, "POST",
        HTTP_MIMETYPE, "application/json",
        HTTP_BODY_MAXLENGTH, 16384
    ], payload);
}

pollScene() {
    if (SCENE_ID == "") return;
    gSceneReq = llHTTPRequest(VIRVI_API + "/hook/scene?sceneId=" + llEscapeURL(SCENE_ID), [
        HTTP_METHOD, "GET",
        HTTP_BODY_MAXLENGTH, 16384
    ], "");
}

default {
    state_entry() {
        llReleaseURL(gCallbackUrl);
        llRequestURL();
        llSetTimerEvent(240.0);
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
        } else if (method == "POST") {
            llHTTPResponse(id, 200, "{\"ok\":true}");
            pollScene();
        } else {
            llHTTPResponse(id, 200, "{\"ok\":true}");
        }
    }

    http_response(key request_id, integer status, list metadata, string body) {
        if (status >= 200 && status < 300 && (request_id == gRegReq || request_id == gSceneReq)) {
            dispatchSceneJson(body);
        }
    }
}
