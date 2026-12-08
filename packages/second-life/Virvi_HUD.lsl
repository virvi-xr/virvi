// Virvi v2 — Second Life In-World HUD Script (LIV-199)
// Wear this prim on any HUD attachment point (e.g. Top Right).
// Touch the HUD to pair with your Virvi account and control Presets, Video Screens, and Images in-world.

string VIRVI_API = "https://virvi.io";
string SCENE_ID  = ""; // Paste your Virvi Scene UUID

integer MENU_CHAN = -9182736;
integer gListenHandle = 0;

string gSecret = "";
string gPairCode = "";
string gPairingId = "";
string gToken = "";
string gSceneName = "Virvi Scene";
string gMode = "main"; // main | presets | videos | images

list gPresetIds = [];
list gPresetNames = [];
list gVideoIds = [];
list gVideoNames = [];
list gVideoLive = [];
list gImageIds = [];
list gImageNames = [];
list gImageOn = [];

key gPairReq = NULL_KEY;
key gClaimReq = NULL_KEY;
key gRenewReq = NULL_KEY;
key gStateReq = NULL_KEY;
key gEditReq = NULL_KEY;

string makeSecret() {
    return llSHA256String((string)llGetOwner() + ":" + (string)llGenerateKey() + ":" + (string)llGetUnixTime());
}

startPairing() {
    if (SCENE_ID == "") {
        llOwnerSay("Virvi HUD: Set SCENE_ID inside Virvi_HUD.lsl first.");
        return;
    }
    gSecret = makeSecret();
    string payload = llList2Json(JSON_OBJECT, [
        "sceneId", SCENE_ID,
        "avatarKey", (string)llGetOwner(),
        "avatarName", llKey2Name(llGetOwner()),
        "secretHash", llSHA256String(gSecret)
    ]);
    gPairReq = llHTTPRequest(VIRVI_API + "/api/sl/pair", [
        HTTP_METHOD, "POST",
        HTTP_MIMETYPE, "application/json",
        HTTP_BODY_MAXLENGTH, 2048
    ], payload);
}

claimPairing() {
    if (gPairCode == "" || gSecret == "") return;
    string payload = llList2Json(JSON_OBJECT, ["secret", gSecret]);
    gClaimReq = llHTTPRequest(VIRVI_API + "/api/sl/pair/" + gPairCode + "/claim", [
        HTTP_METHOD, "POST",
        HTTP_MIMETYPE, "application/json",
        HTTP_BODY_MAXLENGTH, 2048
    ], payload);
}

renewPass() {
    if (gPairingId == "" || gSecret == "") return;
    string payload = llList2Json(JSON_OBJECT, ["secret", gSecret]);
    gRenewReq = llHTTPRequest(VIRVI_API + "/api/sl/pairings/" + gPairingId + "/renew", [
        HTTP_METHOD, "POST",
        HTTP_MIMETYPE, "application/json",
        HTTP_BODY_MAXLENGTH, 2048
    ], payload);
}

fetchState() {
    if (gToken == "") return;
    gStateReq = llHTTPRequest(VIRVI_API + "/api/sl/hud/state", [
        HTTP_METHOD, "GET",
        HTTP_CUSTOM_HEADER, "Authorization", "Bearer " + gToken,
        HTTP_BODY_MAXLENGTH, 16384
    ], "");
}

showMainMenu() {
    gMode = "main";
    llDialog(llGetOwner(), "Virvi HUD — " + gSceneName + "\nChoose what to manage:", [
        "Presets", "Video Screens", "Images", "Refresh", "Re-Pair HUD"
    ], MENU_CHAN);
}

default {
    state_entry() {
        llListenRemove(gListenHandle);
        gListenHandle = llListen(MENU_CHAN, "", llGetOwner(), "");
        llSetText("Virvi HUD\nTouch to open", <0.25, 0.78, 1.0>, 1.0);
    }

    touch_start(integer num_detected) {
        if (llDetectedKey(0) != llGetOwner()) return;
        if (gToken == "") {
            startPairing();
        } else {
            fetchState();
        }
    }

    timer() {
        if (gToken == "" && gPairCode != "") {
            claimPairing();
        } else if (gToken != "" && gPairingId != "") {
            renewPass();
        }
    }

    listen(integer chan, string name, key id, string msg) {
        if (id != llGetOwner()) return;
        if (msg == "Re-Pair HUD") {
            gToken = "";
            gPairingId = "";
            startPairing();
            return;
        }
        if (msg == "Refresh") {
            fetchState();
            return;
        }
        if (msg == "Back") {
            showMainMenu();
            return;
        }
        if (gMode == "main") {
            if (msg == "Presets") {
                gMode = "presets";
                list btns = ["Back"] + llList2List(gPresetNames, 0, 10);
                llDialog(llGetOwner(), "Switch active preset:", btns, MENU_CHAN);
            } else if (msg == "Video Screens") {
                gMode = "videos";
                list btns = ["Back"] + llList2List(gVideoNames, 0, 10);
                llDialog(llGetOwner(), "Toggle live stream on a video screen:", btns, MENU_CHAN);
            } else if (msg == "Images") {
                gMode = "images";
                list btns = ["Back"] + llList2List(gImageNames, 0, 10);
                llDialog(llGetOwner(), "Toggle an image display on/off:", btns, MENU_CHAN);
            }
            return;
        }
        if (gMode == "presets") {
            integer idx = llListFindList(gPresetNames, [msg]);
            if (idx >= 0) {
                string pid = llList2String(gPresetIds, idx);
                gEditReq = llHTTPRequest(VIRVI_API + "/api/sl/hud/preset", [
                    HTTP_METHOD, "POST",
                    HTTP_MIMETYPE, "application/json",
                    HTTP_CUSTOM_HEADER, "Authorization", "Bearer " + gToken,
                    HTTP_BODY_MAXLENGTH, 2048
                ], llList2Json(JSON_OBJECT, ["presetId", pid]));
            }
        } else if (gMode == "videos") {
            integer idx2 = llListFindList(gVideoNames, [msg]);
            if (idx2 >= 0) {
                string vid = llList2String(gVideoIds, idx2);
                integer curLive = llList2Integer(gVideoLive, idx2);
                string nextLive = JSON_TRUE;
                if (curLive) nextLive = JSON_FALSE;
                gEditReq = llHTTPRequest(VIRVI_API + "/api/sl/hud/video", [
                    HTTP_METHOD, "POST",
                    HTTP_MIMETYPE, "application/json",
                    HTTP_CUSTOM_HEADER, "Authorization", "Bearer " + gToken,
                    HTTP_BODY_MAXLENGTH, 2048
                ], "{\"elementId\":\"" + vid + "\",\"isLive\":" + nextLive + "}");
            }
        } else if (gMode == "images") {
            integer idx3 = llListFindList(gImageNames, [msg]);
            if (idx3 >= 0) {
                string iid = llList2String(gImageIds, idx3);
                integer curOn = llList2Integer(gImageOn, idx3);
                string nextOn = JSON_TRUE;
                if (curOn) nextOn = JSON_FALSE;
                gEditReq = llHTTPRequest(VIRVI_API + "/api/sl/hud/image", [
                    HTTP_METHOD, "POST",
                    HTTP_MIMETYPE, "application/json",
                    HTTP_CUSTOM_HEADER, "Authorization", "Bearer " + gToken,
                    HTTP_BODY_MAXLENGTH, 2048
                ], "{\"elementId\":\"" + iid + "\",\"enabled\":" + nextOn + "}");
            }
        }
    }

    http_response(key request_id, integer status, list metadata, string body) {
        if (request_id == gPairReq && status >= 200 && status < 300) {
            gPairCode = llJsonGetValue(body, ["code"]);
            string approveUrl = llJsonGetValue(body, ["approveUrl"]);
            llOwnerSay("Virvi HUD pairing code: " + gPairCode);
            llOwnerSay("Open this link in your browser to approve: " + approveUrl);
            llSetTimerEvent(5.0);
            return;
        }
        if (request_id == gClaimReq && status >= 200 && status < 300) {
            string st = llJsonGetValue(body, ["status"]);
            if (st == "approved") {
                gToken = llJsonGetValue(body, ["token"]);
                gPairingId = llJsonGetValue(body, ["pairingId"]);
                gSceneName = llJsonGetValue(body, ["sceneName"]);
                llSetTimerEvent(3600.0); // Renew every hour (token lasts 2h)
                llOwnerSay("Virvi HUD paired to " + gSceneName + "!");
                fetchState();
            } else if (st == "expired") {
                gPairCode = "";
                llSetTimerEvent(0.0);
                llOwnerSay("Virvi HUD pairing code expired. Touch the HUD to start again.");
            }
            return;
        }
        if (request_id == gRenewReq) {
            if (status >= 200 && status < 300) {
                gToken = llJsonGetValue(body, ["token"]);
            } else {
                gToken = "";
                gPairingId = "";
                llSetTimerEvent(0.0);
                llOwnerSay("Virvi HUD pairing was revoked. Touch the HUD to pair again.");
            }
            return;
        }
        if (request_id == gStateReq && status >= 200 && status < 300) {
            gSceneName = llJsonGetValue(body, ["sceneName"]);
            gPresetIds = []; gPresetNames = [];
            gVideoIds = []; gVideoNames = []; gVideoLive = [];
            gImageIds = []; gImageNames = []; gImageOn = [];

            list pList = llJson2List(llJsonGetValue(body, ["presets"]));
            integer i;
            for (i = 0; i < llGetListLength(pList); ++i) {
                string item = llList2String(pList, i);
                gPresetIds += [llJsonGetValue(item, ["id"])];
                gPresetNames += [llGetSubString(llJsonGetValue(item, ["name"]), 0, 22)];
            }
            list vList = llJson2List(llJsonGetValue(body, ["videos"]));
            for (i = 0; i < llGetListLength(vList); ++i) {
                string item2 = llList2String(vList, i);
                gVideoIds += [llJsonGetValue(item2, ["id"])];
                gVideoNames += [llGetSubString(llJsonGetValue(item2, ["name"]), 0, 22)];
                gVideoLive += [llJsonGetValue(item2, ["isLive"]) == JSON_TRUE];
            }
            list iList = llJson2List(llJsonGetValue(body, ["images"]));
            for (i = 0; i < llGetListLength(iList); ++i) {
                string item3 = llList2String(iList, i);
                gImageIds += [llJsonGetValue(item3, ["id"])];
                gImageNames += [llGetSubString(llJsonGetValue(item3, ["name"]), 0, 22)];
                gImageOn += [llJsonGetValue(item3, ["enabled"]) == JSON_TRUE];
            }
            showMainMenu();
            return;
        }
        if (request_id == gEditReq) {
            if (status >= 200 && status < 300) {
                llOwnerSay("Virvi HUD: Updated.");
                fetchState();
            } else {
                llOwnerSay("Virvi HUD: Update failed (HTTP " + (string)status + ").");
            }
        }
    }
}
