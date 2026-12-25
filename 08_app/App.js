import React, { useState, useEffect, useLayoutEffect, useRef, useMemo } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  Platform,
  StatusBar,
  KeyboardAvoidingView,
  Alert,
  AppState,
  Image,
  Switch,
  useColorScheme,
} from "react-native";
import { SafeAreaView, SafeAreaProvider } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import * as SystemUI from "expo-system-ui";
import * as ImagePicker from "expo-image-picker";
import Tetris from "./Tetris";
import Markdown from "./Markdown";
var DateTimePicker = Platform.OS === "web" ? null : require("@react-native-community/datetimepicker").default;

const API_BASE = process.env.EXPO_PUBLIC_API_BASE || "https://huxa.is";
const APP_VERSION = "0.5.24";

// On web the token is also kept in a cookie on the parent domain (huxa.is), so a
// token entered on huxa.is is picked up by the dev-<topic>.huxa.is previews and
// the other way round. localStorage is per origin and would ask again on each.
var TOKEN_COOKIE = "huxa_token";

function tokenCookieDomain() {
  var host = window.location.hostname;
  var parts = host.split(".");
  if (parts.length < 2 || /^[\d.]+$/.test(host)) return "";
  return "; Domain=" + parts.slice(-2).join(".");
}

function readTokenCookie() {
  if (Platform.OS !== "web" || typeof document === "undefined") return "";
  var m = document.cookie.match(new RegExp("(?:^|; )" + TOKEN_COOKIE + "=([^;]*)"));
  return m ? decodeURIComponent(m[1]) : "";
}

function writeTokenCookie(t) {
  if (Platform.OS !== "web" || typeof document === "undefined") return;
  var secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = TOKEN_COOKIE + "=" + encodeURIComponent(t) + "; Path=/; Max-Age=315360000; SameSite=Lax" + secure + tokenCookieDomain();
}
// Dictation streams the mic to an OpenAI Realtime transcription session (see startDictation).
// Needs a secure context (https or localhost) for getUserMedia. Not wired up for native yet.
const DICTATION_SUPPORTED = Platform.OS === "web" && typeof navigator !== "undefined" && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && typeof WebSocket !== "undefined" && !!(window.AudioContext || window.webkitAudioContext);
// huxa.is/quick starts a quick log as soon as the app opens
const QUICK_START = DICTATION_SUPPORTED && window.location.pathname.replace(/\/+$/, "") === "/quick";
const REALTIME_URL ="wss://api.openai.com/v1/realtime";
// A session secret fetched ahead of a take is used within this time; the backend lets it live 120 s
const SESSION_FRESH_MS = 90000;
// The session takes mono 16-bit PCM at 24 kHz. The worklet batches mic samples into blocks so
// the main thread gets a message every ~40 ms rather than every 128 frames.
const PCM_RATE = 24000;
const PCM_WORKLET = "class P extends AudioWorkletProcessor{constructor(){super();this.buf=new Float32Array(2048);this.n=0}process(inputs){var ch=inputs[0]&&inputs[0][0];if(!ch)return true;for(var i=0;i<ch.length;i++){this.buf[this.n++]=ch[i];if(this.n===this.buf.length){this.port.postMessage(this.buf);this.buf=new Float32Array(2048);this.n=0}}return true}}registerProcessor('huxa-pcm',P);";
// After stop, how long to wait for the final transcript before settling for the live draft
const FINAL_WAIT_MS = 10000;
// The field grows to this many lines while dictating so the live transcript has room
const DICTATE_LINES = 7, DICTATE_LINE_H = 22;
function pcmBase64(int16) {
  var bytes = new Uint8Array(int16.buffer), s = "";
  for (var i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
// Level graph: one bar per LEVEL_MS of audio, newest at the right edge, scrolled left between samples
const LEVEL_MS = 70, LEVEL_PITCH = 6, LEVEL_BAR_W = 3, LEVEL_MIN_H = 4, LEVEL_MAX_H = 26;
// After MAX_RECORD_MS the bar asks "Still talking?" for PROMPT_S seconds while recording continues;
// no answer stops and transcribes, Yes grants another MAX_RECORD_MS
const MAX_RECORD_MS = 5 * 60 * 1000, PROMPT_S = 10;
// Waiting wave (mic opening, transcribing) is a CSS animation: it keeps moving while the main
// thread is busy handing over the microphone, which a canvas loop cannot.
const WAVE_PERIOD_S = 1.2, WAVE_STAGGER_S = 0.06, WAVE_BARS = 120;
if (DICTATION_SUPPORTED) {
  var waveStyle = document.createElement("style");
  waveStyle.textContent = "@keyframes huxa-wave{0%,100%{transform:scaleY(" + (LEVEL_MIN_H / LEVEL_MAX_H) + ")}50%{transform:scaleY(1)}}";
  document.head.appendChild(waveStyle);
}
function waveLevel(k, elapsedS) {
  // Same shape as the CSS keyframes: bar k (from the right) runs WAVE_STAGGER_S ahead per bar
  var p = ((elapsedS + k * WAVE_STAGGER_S) % WAVE_PERIOD_S) / WAVE_PERIOD_S;
  return 0.5 - 0.5 * Math.cos(2 * Math.PI * p);
}
function WaveBars(props) {
  var bars = [];
  for (var k = 0; k < WAVE_BARS; k++) {
    bars.push(<span key={k} style={{ flex: "none", width: LEVEL_BAR_W, height: LEVEL_MAX_H, margin: "0 " + ((LEVEL_PITCH - LEVEL_BAR_W) / 2) + "px", borderRadius: 1.5, background: props.color, transformOrigin: "center", animation: "huxa-wave " + WAVE_PERIOD_S + "s ease-in-out infinite", animationDelay: (-(WAVE_BARS - 1 - k) * WAVE_STAGGER_S) + "s" }} />);
  }
  return <div style={{ flex: 1, minWidth: 0, height: 28, marginLeft: props.margin, marginRight: props.margin, display: "flex", alignItems: "center", justifyContent: "flex-end", overflow: "hidden" }}>{bars}</div>;
}
// Whole image at its own shape: wide ones fill the card, tall ones are capped in height
function FeedbackImage(props) {
  var _r = useState(null), ratio = _r[0], setRatio = _r[1];
  useEffect(function () {
    var alive = true;
    Image.getSize(props.uri, function (w, h) { if (alive && w && h) setRatio(w / h); }, function () {});
    return function () { alive = false; };
  }, [props.uri]);
  if (!ratio) return null;
  var size = ratio >= 1 ? { width: "100%" } : { height: 420, maxWidth: "100%", alignSelf: "flex-start" };
  return <Image source={{ uri: props.uri }} style={[{ aspectRatio: ratio, borderRadius: props.radius, marginTop: 8 }, size]} resizeMode="contain" />;
}
function MicIcon(props) {
  var c = props.color;
  return (
    <View style={{ width: 22, height: 22, alignItems: "center" }}>
      <View style={{ width: 8, height: 13, borderRadius: 4, backgroundColor: c }} />
      <View style={{ position: "absolute", top: 7, width: 16, height: 10, borderWidth: 2, borderTopWidth: 0, borderColor: c, borderBottomLeftRadius: 8, borderBottomRightRadius: 8 }} />
      <View style={{ position: "absolute", top: 17, width: 2, height: 3, backgroundColor: c }} />
      <View style={{ position: "absolute", top: 20, width: 10, height: 2, borderRadius: 1, backgroundColor: c }} />
    </View>
  );
}

const COLOR_PROFILES = {
  dark: {
    name: "Dark",
    bg: "#101c30",
    surface: "#182848",
    input: "#203660",
    text: "#c8dce8",
    muted: "#6890b0",
    accent: "#c85060",
    success: "#58c8d8",
    error: "#d04848",
    radius: 10,
    statusBar: "light-content",
  },
  light: {
    name: "Light",
    bg: "#f0f4f8",
    surface: "#ffffff",
    input: "#dce4ee",
    text: "#1a2540",
    muted: "#6b7c93",
    accent: "#d65060",
    success: "#3bada4",
    error: "#d94545",
    radius: 10,
    statusBar: "dark-content",
  },
};
const PROFILE_KEYS = ["auto"].concat(Object.keys(COLOR_PROFILES));
const DEFAULT_PROFILE = "auto";

function resolveProfile(profileKey, osScheme) {
  if (profileKey === "auto") {
    return osScheme === "light" ? "light" : "dark";
  }
  return profileKey;
}

function getColors(profileKey, osScheme) {
  var resolved = resolveProfile(profileKey, osScheme);
  return COLOR_PROFILES[resolved] || COLOR_PROFILES.dark;
}

var QUERY_EFFORTS = [
  { key: "low", label: "Low", hint: "About 1s. Summaries and quick lookups. Unreliable for counting." },
  { key: "mid", label: "Mid", hint: "About 4s. Counting and comparisons, right most of the time." },
  { key: "high", label: "High", hint: "10-20s. When the answer has to be exact, or for patterns across months." },
];

// On web the content column is capped at 600px; the gutter grows with the window beyond that.
var GUTTER = Platform.OS === "web" ? "max(20px, 50vw - 300px)" : 20;
var NEG_GUTTER = Platform.OS === "web" ? "min(-20px, 300px - 50vw)" : -20;

function makeStyles(C) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: C.bg, alignItems: "center", paddingTop: Platform.OS === "android" ? StatusBar.currentHeight : 0, paddingHorizontal: GUTTER },
    scroll: { alignSelf: "stretch", marginHorizontal: NEG_GUTTER },
    scrollInset: { paddingHorizontal: 20 },
    scrollGutter: { paddingHorizontal: GUTTER },
    scrollContent: { alignItems: "center", paddingBottom: 40, width: "100%" },
    title: { fontSize: 28, color: C.text, fontWeight: "300", marginTop: 20, marginBottom: 20, letterSpacing: 2 },
    label: { fontSize: 14, color: C.muted, textTransform: "uppercase", letterSpacing: 1, marginBottom: 15 },
    labelSmall: { fontSize: 12, color: C.muted, textTransform: "uppercase", letterSpacing: 1, marginBottom: 10 },
    idleButtons: { width: "100%", gap: 12 },
    btn: { backgroundColor: C.accent, borderRadius: 25, paddingVertical: 16, alignItems: "center" },
    btnSecondary: { backgroundColor: C.surface },
    btnText: { color: C.text, fontSize: 16, fontWeight: "600", textTransform: "uppercase", letterSpacing: 1 },
    btnSubmit: { backgroundColor: C.accent, borderRadius: 25, paddingVertical: 14, paddingHorizontal: 24, alignItems: "center", flex: 1 },
    btnSubmitText: { color: C.text, fontSize: 14, fontWeight: "600", textTransform: "uppercase" },
    btnBack: { borderRadius: 25, borderWidth: 1, borderColor: C.muted, paddingVertical: 14, paddingHorizontal: 24, alignItems: "center", flex: 1 },
    btnBackText: { color: C.muted, fontSize: 14, fontWeight: "600", textTransform: "uppercase" },
    row: { flexDirection: "row", width: "100%", gap: 12, marginTop: 12 },
    halfRow: { flexDirection: "row", width: "50%", marginTop: 12, marginBottom: 16 },
    datePickerRow: { flexDirection: "row", justifyContent: "center", alignItems: "center", marginBottom: 16 },
    dateArrowLeft: { color: C.muted, fontSize: 18, marginRight: Platform.OS === "web" ? 4 : -4 },
    dateArrowRight: { color: C.muted, fontSize: 18, marginLeft: Platform.OS === "web" ? 4 : 6, marginRight: Platform.OS === "web" ? 18 : 0 },
    input: { width: "100%", backgroundColor: C.input, borderRadius: 25, padding: 14, color: C.text, fontSize: 16, marginBottom: 12, outlineOffset: -2 },
    inputText: { color: C.text, fontSize: 16 },
    textArea: { minHeight: 80, textAlignVertical: "top", borderRadius: 12 },
    categoryGrid: { width: "100%", gap: 8 },
    categoryBtn: { backgroundColor: C.surface, borderRadius: 25, paddingVertical: 14, alignItems: "center" },
    categoryBtnText: { color: C.text, fontSize: 14, fontWeight: "600", textTransform: "uppercase", letterSpacing: 1 },
    categoryManageRow: { flexDirection: "row", alignItems: "center", backgroundColor: C.surface, borderRadius: 15, padding: 12, width: "100%", marginBottom: 8, gap: 10 },
    categoryManageLabel: { flex: 1, color: C.text, fontSize: 14, fontWeight: "600", textTransform: "uppercase", letterSpacing: 1 },
    categoryManageLabelOff: { color: C.muted },
    categoryMoveBtn: { paddingHorizontal: 8, paddingVertical: 4 },
    categoryMoveBtnText: { color: C.muted, fontSize: 16 },
    fieldCountText: { color: C.muted, fontSize: 11, marginTop: 2 },
    fieldTypePill: { flex: 1, backgroundColor: C.surface, borderRadius: 25, paddingVertical: 8, alignItems: "center" },
    fieldTypePillActive: { backgroundColor: C.accent },
    fieldTypePillText: { color: C.muted, fontSize: 12, fontWeight: "600" },
    fieldTypePillTextActive: { color: C.text },
    composeFieldBlock: { width: "100%", marginBottom: 12 },
    metricLine: { color: C.muted, fontSize: 12, marginTop: 2 },
    manageLink: { marginTop: 20 },
    manageLinkText: { color: C.muted, fontSize: 13 },
    submitNewSection: { width: "100%", marginTop: 24, paddingTop: 16, borderTopWidth: 1, borderTopColor: C.input },
    historyTabs: { flexDirection: "row", width: "100%", gap: 8, marginBottom: 12 },
    historyTab: { flex: 1, backgroundColor: C.surface, borderRadius: 25, paddingVertical: 10, alignItems: "center" },
    historyTabActive: { backgroundColor: C.accent },
    historyTabText: { color: C.muted, fontSize: 14, fontWeight: "600" },
    historyTabTextActive: { color: C.text },
    historyScroll: { flex: 1, alignSelf: "stretch", marginHorizontal: NEG_GUTTER },
    historyScrollContent: { gap: 8, paddingBottom: 20, paddingHorizontal: GUTTER },
    eventCard: { backgroundColor: C.surface, borderRadius: 15, padding: 12 },
    eventHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 6 },
    badge: { backgroundColor: C.input, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
    badgeText: { color: C.text, fontSize: 11, fontWeight: "600", textTransform: "uppercase" },
    eventTime: { color: C.muted, fontSize: 12 },
    eventText: { color: C.text, fontSize: 14, lineHeight: 20 },
    editBtn: { marginTop: 8, borderWidth: 1, borderColor: C.muted, borderRadius: 25, paddingVertical: 6, paddingHorizontal: 14, alignSelf: "flex-start" },
    editBtnText: { color: C.muted, fontSize: 12, fontWeight: "600" },
    emptyText: { color: C.muted, fontSize: 14, textAlign: "center", marginTop: 20 },
    summaryBox: { backgroundColor: C.surface, borderRadius: 15, padding: 14, width: "100%", marginBottom: 16 },
    summaryText: { color: C.text, fontSize: 14, lineHeight: 20 },
    progressText: { color: C.muted, fontSize: 12, marginBottom: 8 },
    question: { color: C.text, fontSize: 16, marginBottom: 16, textAlign: "center" },
    scaleGrid: { marginBottom: 16, width: "100%", gap: 8 },
    scaleRow: { flexDirection: "row", justifyContent: "flex-start", gap: 8, width: "100%" },
    scaleBtn: { backgroundColor: C.surface, borderRadius: 8, flex: 1, height: 50, alignItems: "center", justifyContent: "center" },
    scaleBtnSelected: { backgroundColor: C.accent },
    scaleBtnText: { color: C.text, fontSize: 16, fontWeight: "600" },
    scaleBtnTextSelected: { color: "#fff" },
    reviewItem: { backgroundColor: C.surface, borderRadius: 15, padding: 12, width: "100%", marginBottom: 8 },
    reviewLabel: { color: C.muted, fontSize: 12, textTransform: "uppercase", marginBottom: 4 },
    reviewValue: { color: C.text, fontSize: 14 },
    settingsBtn: { position: "absolute", bottom: 60 },
    settingsBtnText: { color: C.muted, fontSize: 12 },
    versionBtn: { position: "absolute", bottom: 30 },
    version: { color: C.muted, fontSize: 12 },
    toast: { position: "absolute", bottom: 100, borderRadius: 25, paddingVertical: 10, paddingHorizontal: 20 },
    toastSuccess: { backgroundColor: C.success },
    toastError: { backgroundColor: C.error },
    toastText: { color: "#fff", fontSize: 14, fontWeight: "600" },
    dictateWrap: { width: "100%" },
    quickLogBtn: { flexDirection: "row", justifyContent: "center", gap: 10 },
    quickLogBar: { paddingHorizontal: 12 },
    quickStopBtn: { flex: 1, minHeight: 120, width: "100%", marginTop: 16, marginBottom: 96, backgroundColor: C.accent, borderRadius: 25, alignItems: "center", justifyContent: "center", gap: 18 },
    quickStopSquare: { width: 56, height: 56, borderRadius: 12, backgroundColor: C.text },
    dictateMic: { position: "absolute", right: 10, bottom: 22, width: 30, height: 30, alignItems: "center", justifyContent: "center" },
    dictateBar: { minHeight: 48, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
    liveArea: { minHeight: DICTATE_LINES * DICTATE_LINE_H + 28, lineHeight: DICTATE_LINE_H, paddingRight: 14 },
    dictateIconBtn: { width: 30, height: 30, borderRadius: 15, backgroundColor: C.surface, alignItems: "center", justifyContent: "center" },
    dictateX: { width: 14, height: 14, alignItems: "center", justifyContent: "center" },
    dictateXBar: { position: "absolute", width: 16, height: 2.5, borderRadius: 1.5, backgroundColor: C.text },
    dictateStop: { width: 13, height: 13, borderRadius: 3, backgroundColor: C.text },
    dictateHint: { color: C.muted, fontSize: 12, textTransform: "uppercase", letterSpacing: 1 },
    dictatePrompt: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10, marginHorizontal: 10 },
    dictatePromptText: { color: C.text, fontSize: 14, fontWeight: "600" },
    dictatePromptBtn: { backgroundColor: C.accent, borderRadius: 15, paddingVertical: 6, paddingHorizontal: 14 },
    dictatePromptBtnText: { color: C.text, fontSize: 12, fontWeight: "600", textTransform: "uppercase", letterSpacing: 1 },
    confirmOverlay: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.6)", alignItems: "center", justifyContent: "center", padding: 20 },
    confirmBox: { backgroundColor: C.surface, borderRadius: 15, padding: 20, width: "100%", maxWidth: 340 },
    confirmTitle: { color: C.text, fontSize: 16, fontWeight: "600", marginBottom: 8 },
    confirmMessage: { color: C.muted, fontSize: 14, lineHeight: 20, marginBottom: 20 },
    confirmRow: { flexDirection: "row", gap: 12 },
    profileRow: { flexDirection: "row", width: "100%", gap: 8, marginBottom: 16 },
    profileBtn: { flex: 1, borderRadius: 25, paddingVertical: 12, alignItems: "center", borderWidth: 2, borderColor: "transparent" },
    profileBtnActive: { borderColor: C.accent },
    profileBtnText: { fontSize: 13, fontWeight: "600" },
    profileSwatch: { width: 24, height: 24, borderRadius: 12, marginBottom: 4, borderWidth: 1, borderColor: C.muted },
    settingsSectionLabel: { fontSize: 12, color: C.muted, textTransform: "uppercase", letterSpacing: 1, marginBottom: 8, marginTop: 20, alignSelf: "flex-start" },
    settingsHint: { fontSize: 12, color: C.muted, alignSelf: "flex-start", marginTop: 6 },
  });
}

function WebDateInput(props) {
  var inputRef = useRef(null);
  var colors = props.colors;
  var val = props.mode === "time"
    ? props.value.toTimeString().slice(0, 5)
    : props.value.toISOString().slice(0, 10);
  return React.createElement("input", {
    ref: inputRef,
    type: props.mode === "time" ? "time" : "date",
    value: val,
    onClick: function (e) { e.stopPropagation(); if (inputRef.current && inputRef.current.showPicker) inputRef.current.showPicker(); },
    onChange: function (e) {
      var d = new Date(props.value);
      if (props.mode === "time") {
        var parts = e.target.value.split(":");
        d.setHours(parseInt(parts[0], 10), parseInt(parts[1], 10));
      } else {
        var dp = e.target.value.split("-");
        d = new Date(parseInt(dp[0], 10), parseInt(dp[1], 10) - 1, parseInt(dp[2], 10), props.value.getHours(), props.value.getMinutes());
      }
      if (props.onChange) props.onChange(null, d);
    },
    style: { backgroundColor: colors.surface, color: colors.text, border: "1px solid " + colors.muted, borderRadius: 8, padding: 8, fontSize: 16 },
  });
}

// A multiline TextInput that grows with its text up to GROW_MAX_H, then scrolls. Native does
// this on its own; a web textarea keeps its height, so it is set from scrollHeight. The height
// is only reset when text was removed: resetting on every key makes the page jump.
const GROW_MAX_H = 240;
function GrowInput(props) {
  var ref = useRef(null);
  var lastLen = useRef(0);
  useLayoutEffect(function () {
    var el = ref.current;
    if (Platform.OS !== "web" || !el || !el.style) return;
    var len = (props.value || "").length;
    if (len < lastLen.current) el.style.height = "auto";
    lastLen.current = len;
    if (el.scrollHeight > el.clientHeight) el.style.height = Math.min(el.scrollHeight, GROW_MAX_H) + "px";
  }, [props.value]);
  return <TextInput {...props} ref={ref} style={[props.style, { maxHeight: GROW_MAX_H }]} />;
}

const DIARY_QUESTIONS = [
  { key: "headaches", label: "Headaches", question: "How are your headaches today?", type: "scale", min: 1, max: 10 },
  { key: "energy", label: "Energy", question: "How is your energy level today?", type: "scale", min: 1, max: 10 },
  { key: "gut", label: "Gut Status", question: "How is your gut feeling today?", type: "text" },
  { key: "physical", label: "Physical Well-Being", question: "How is your general physical well-being today?", type: "text" },
  { key: "mental", label: "Mental / Emotional", question: "How is your mental or emotional state today?", type: "text" },
  { key: "life", label: "Life / Events", question: "What is happening in your life or on your mind today?", type: "text" },
  { key: "activity", label: "Physical Activity", question: "What physical activity did you do today, if any?", type: "text" },
  { key: "gratitude", label: "Gratitude / Small Win", question: "What is one thing you're grateful for or a small win from today?", type: "text" },
];
const SCALE_QUESTIONS = DIARY_QUESTIONS.filter(function (q) { return q.type === "scale"; });
const TEXT_QUESTIONS = DIARY_QUESTIONS.filter(function (q) { return q.type === "text"; });
const DIARY_STEPS = SCALE_QUESTIONS.concat(TEXT_QUESTIONS);
const FIELD_TYPES = [
  { key: "scale", label: "1–10" },
  { key: "number", label: "Number" },
  { key: "duration", label: "HH:MM" },
  { key: "boolean", label: "Yes/No" },
  { key: "text", label: "Text" },
];

function fieldTypeLabel(type) {
  var t = FIELD_TYPES.find(function (x) { return x.key === type; });
  return t ? t.label : type;
}

function formatDuration(hours) {
  var mins = Math.round(hours * 60);
  var m = mins % 60;
  return Math.floor(mins / 60) + ":" + (m < 10 ? "0" : "") + m;
}

function slugifyKey(label) {
  return label.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

const DEFAULT_CATEGORIES = [
  { key: "Event", label: "Event", enabled: true },
  { key: "Intervention", label: "Intervention", enabled: true },
  { key: "Symptom", label: "Symptom", enabled: true },
  { key: "Decision", label: "Decision", enabled: true },
  { key: "Thought", label: "Thought", enabled: true },
  { key: "Sleep", label: "Sleep", enabled: true, fields: [
    { key: "sleep_score", label: "Sleep score (Apple Watch)", type: "number" },
    { key: "sleep_hours", label: "Hours slept (Apple Watch)", type: "duration" },
    { key: "sleep_quality", label: "Sleep quality", type: "scale" },
    { key: "rested", label: "How rested I feel", type: "scale" },
    { key: "hip_pain", label: "Hip pain in the night", type: "scale" },
    { key: "stomach", label: "Stomach in the night", type: "scale" },
    { key: "dreams", label: "Dreams", type: "text" },
  ] },
];

function generateUUID() {
  return "10000000-1000-4000-8000-100000000000".replace(/[018]/g, function (c) {
    var r = (Math.random() * 16) | 0;
    return (c ^ (r & (15 >> (c / 4)))).toString(16);
  });
}

function todayStr() { return new Date().toISOString().slice(0, 10); }
function yesterdayStr() { var d = new Date(); d.setDate(d.getDate() - 1); return d.toISOString().slice(0, 10); }
function formatTime(s) { return s ? s.slice(11, 16) : ""; }

function shiftDate(date, days) {
  var d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

export default function App() {
  return <SafeAreaProvider><AppContent /></SafeAreaProvider>;
}

function AppContent() {
  var _a = useState("idle"), screen = _a[0], setScreen = _a[1];
  var _b = useState(""), token = _b[0], setToken = _b[1];
  var _c = useState(""), tokenInput = _c[0], setTokenInput = _c[1];
  var _ar = useState(true), authRequired = _ar[0], setAuthRequired = _ar[1];
  var _d = useState(null), toast = _d[0], setToast = _d[1];
  var _cd = useState(null), confirmDialog = _cd[0], setConfirmDialog = _cd[1];

  var _e = useState(null), selectedType = _e[0], setSelectedType = _e[1];
  var _f = useState(""), composeText = _f[0], setComposeText = _f[1];
  var _g = useState(new Date()), composeDate = _g[0], setComposeDate = _g[1];
  var _h = useState(false), showDatePicker = _h[0], setShowDatePicker = _h[1];
  var _i = useState(null), editingEventId = _i[0], setEditingEventId = _i[1];

  var _j = useState(todayStr()), historyDate = _j[0], setHistoryDate = _j[1];
  var _k = useState("events"), historyTab = _k[0], setHistoryTab = _k[1];
  var _l = useState([]), historyEvents = _l[0], setHistoryEvents = _l[1];
  var _m = useState(null), historyDiary = _m[0], setHistoryDiary = _m[1];
  var _n = useState(false), historyLoading = _n[0], setHistoryLoading = _n[1];
  var _o = useState(false), showHistoryDatePicker = _o[0], setShowHistoryDatePicker = _o[1];

  var _p = useState(todayStr()), diaryDate = _p[0], setDiaryDate = _p[1];
  var _q = useState({}), diaryAnswers = _q[0], setDiaryAnswers = _q[1];
  var _r = useState(0), diaryStep = _r[0], setDiaryStep = _r[1];
  var _s = useState(""), diarySummary = _s[0], setDiarySummary = _s[1];
  var _t = useState(false), diaryHasExisting = _t[0], setDiaryHasExisting = _t[1];
  var _v = useState(""), bulkText = _v[0], setBulkText = _v[1];

  var _u = useState([]), queue = _u[0], setQueue = _u[1];
  var _w = useState(""), queryText = _w[0], setQueryText = _w[1];
  var _x = useState(""), queryAnswer = _x[0], setQueryAnswer = _x[1];
  var _y = useState(false), queryLoading = _y[0], setQueryLoading = _y[1];
  var _qe = useState("mid"), queryEffort = _qe[0], setQueryEffort = _qe[1];

  var _fb1 = useState("feature"), feedbackType = _fb1[0], setFeedbackType = _fb1[1];
  var _fb2 = useState(""), feedbackText = _fb2[0], setFeedbackText = _fb2[1];
  var _fb3 = useState(null), feedbackPrevScreen = _fb3[0], setFeedbackPrevScreen = _fb3[1];
  var _fb4 = useState([]), feedbackList = _fb4[0], setFeedbackList = _fb4[1];
  var _fb5 = useState(false), feedbackShowList = _fb5[0], setFeedbackShowList = _fb5[1];
  var _fb6 = useState(null), feedbackImage = _fb6[0], setFeedbackImage = _fb6[1];

  var _cat1 = useState(DEFAULT_CATEGORIES), categories = _cat1[0], setCategories = _cat1[1];
  var _cat2 = useState(""), newCategoryName = _cat2[0], setNewCategoryName = _cat2[1];
  var _cat3 = useState(null), editingCategoryKey = _cat3[0], setEditingCategoryKey = _cat3[1];
  var _cat4 = useState(""), newFieldLabel = _cat4[0], setNewFieldLabel = _cat4[1];
  var _cat5 = useState("scale"), newFieldType = _cat5[0], setNewFieldType = _cat5[1];
  var _cm = useState({}), composeMetrics = _cm[0], setComposeMetrics = _cm[1];
  var _ss = useState(false), readingScreenshot = _ss[0], setReadingScreenshot = _ss[1];

  var _cp = useState(DEFAULT_PROFILE), colorProfile = _cp[0], setColorProfile = _cp[1];

  var _dc1 = useState(null), dictation = _dc1[0], setDictation = _dc1[1]; // null | "opening" | "recording" | "transcribing"
  var _dc3 = useState(null), dictationPrompt = _dc3[0], setDictationPrompt = _dc3[1]; // seconds left to answer "Still talking?"
  var _dc4 = useState(""), liveText = _dc4[0], setLiveText = _dc4[1]; // transcript so far of the running take
  var _dc5 = useState(false), needsTap = _dc5[0], setNeedsTap = _dc5[1]; // the browser holds the audio back until a tap (take started by the /quick link)
  var recorderRef = useRef(null);
  var sessionRef = useRef(null); // session secret fetched ahead of the next take: { p, at }
  var quickLogRef = useRef(null);
  var quickStartedRef = useRef(false);
  var liveInputRef = useRef(null);
  var levelCanvasRef = useRef(null);
  var _ql = useState(null), quickLogged = _ql[0], setQuickLogged = _ql[1]; // { event, offline } shown on the home screen after a quick log

  // Sizes the level canvas for the device pixel ratio and draws one bar per LEVEL_PITCH px,
  // right to left, with the height from levelAt(k, x) in 0..1. k is the bar index from the right.
  function drawLevelBars(color, offset, levelAt) {
    var canvas = levelCanvasRef.current;
    if (!canvas) return;
    var dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    var ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = color;
    var x = w - offset;
    for (var k = 0; x + LEVEL_BAR_W > 0; k++, x -= LEVEL_PITCH) {
      var bh = LEVEL_MIN_H + Math.max(0, Math.min(1, levelAt(k, x))) * (LEVEL_MAX_H - LEVEL_MIN_H);
      if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(x, (h - bh) / 2, LEVEL_BAR_W, bh, 1.5); ctx.fill(); }
      else ctx.fillRect(x, (h - bh) / 2, LEVEL_BAR_W, bh);
    }
  }
  var osScheme = useColorScheme();
  var C = useMemo(function () { return getColors(colorProfile, osScheme); }, [colorProfile, osScheme]);
  var st = useMemo(function () { return makeStyles(C); }, [C]);

  useEffect(function () {
    var envToken = process.env.EXPO_PUBLIC_AUTH_TOKEN;
    var cookieToken = readTokenCookie();
    if (envToken) { setToken(envToken); }
    else if (cookieToken) { setToken(cookieToken); AsyncStorage.setItem("huxa_token", cookieToken); }
    else { AsyncStorage.getItem("huxa_token").then(function (t) { if (t) { setToken(t); writeTokenCookie(t); } }); }
    AsyncStorage.getItem("huxa_color_profile").then(function (p) { if (p && COLOR_PROFILES[p]) setColorProfile(p); });
    AsyncStorage.getItem("huxa_query_effort").then(function (e) { if (QUERY_EFFORTS.some(function (o) { return o.key === e; })) setQueryEffort(e); });
    AsyncStorage.getItem("huxa_categories").then(function (val) {
      try { var c = JSON.parse(val); if (Array.isArray(c) && c.length > 0) setCategories(c); } catch (e) {}
    });
    loadQueue();
    fetch(API_BASE + "/health")
      .then(function (res) { return res.json(); })
      .then(function (data) { setAuthRequired(data.auth_required !== false); })
      .catch(function () {}); // backend unreachable: keep asking for a token
  }, []);

  useEffect(function () {
    if (needsToken()) return;
    fetch(API_BASE + "/categories", { headers: authHeaders() })
      .then(function (res) { if (!res.ok) throw new Error("HTTP " + res.status); return res.json(); })
      .then(function (data) {
        if (Array.isArray(data) && data.length > 0) {
          setCategories(data);
          AsyncStorage.setItem("huxa_categories", JSON.stringify(data));
        }
      })
      .catch(function () {}); // offline or error: keep cached/default categories
  }, [token, authRequired]);

  useEffect(function () {
    SystemUI.setBackgroundColorAsync(C.bg);
  }, [C.bg]);

  function showToastMsg(msg, type) {
    setToast({ msg: msg, type: type });
    setTimeout(function () { setToast(null); }, 3000);
  }

  // --- DICTATION ---
  // The mic streams 24 kHz PCM to an OpenAI Realtime transcription session over a WebSocket,
  // opened with a short-lived secret from POST /transcribe/session, and the transcript comes back
  // word by word while speaking. Stop commits the audio; the final text replaces the live draft
  // and goes to onText. Cancel drops the take.
  // Capture starts as soon as the mic is live, not when the socket opens: the session secret and
  // the socket take a second or more, and the audio from that time is held and sent on open.
  function fetchSession() {
    return fetch(API_BASE + "/transcribe/session", { method: "POST", headers: bearerHeader() }).then(function (res) {
      if (!res.ok) return res.json().catch(function () { return {}; }).then(function (b) { throw new Error(b.detail || "HTTP " + res.status); });
      return res.json();
    });
  }

  // The secret is fetched before the mic is pressed, so a take only has to open the socket.
  // Each secret is used for one take; a stale or failed one falls back to fetching on the tap.
  function warmSession() {
    if (!DICTATION_SUPPORTED || needsToken() || document.visibilityState !== "visible" || recorderRef.current) return;
    var warm = sessionRef.current;
    if (warm && Date.now() - warm.at < SESSION_FRESH_MS) return;
    var p = fetchSession();
    p.catch(function () { if (sessionRef.current && sessionRef.current.p === p) sessionRef.current = null; });
    sessionRef.current = { p: p, at: Date.now() };
  }

  useEffect(function () {
    warmSession();
    var timer = setInterval(warmSession, SESSION_FRESH_MS);
    document.addEventListener("visibilitychange", warmSession);
    return function () { clearInterval(timer); document.removeEventListener("visibilitychange", warmSession); };
  }, [token, authRequired]);

  function startDictation(onText) {
    if (recorderRef.current) return;
    // Created inside the tap handler: Safari only lets audio start from a user gesture
    var AC = window.AudioContext || window.webkitAudioContext;
    var rec = { audioCtx: new AC(), ws: null, stream: null, segments: [], cancelled: false, recording: false, open: false, stopping: false, done: false, sent: false, onText: onText };
    recorderRef.current = rec;
    rec.audioCtx.resume();
    rec.workletP = rec.audioCtx.audioWorklet
      ? rec.audioCtx.audioWorklet.addModule(URL.createObjectURL(new Blob([PCM_WORKLET], { type: "application/javascript" }))).then(function () { return true; }, function () { return false; })
      : Promise.resolve(false);
    var waveStart = performance.now();
    setDictation("opening");
    setLiveText("");

    var warm = sessionRef.current;
    sessionRef.current = null;
    var sessionP = warm && Date.now() - warm.at < SESSION_FRESH_MS ? warm.p.catch(fetchSession) : fetchSession();
    var captureP = navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      if (rec.done) { stream.getTracks().forEach(function (t) { t.stop(); }); return; } // cancelled while the mic was opening
      rec.stream = stream;
      rec.recording = true;
      startCapture(rec, stream, waveStart);
      setDictation("recording");
      armRecordingLimit(rec);
    });
    var socketP = sessionP.then(function (session) {
      if (rec.done) return;
      // Browsers cannot set headers on a WebSocket; the secret travels as a subprotocol
      var ws = new WebSocket(REALTIME_URL, ["realtime", "openai-insecure-api-key." + session.client_secret]);
      rec.ws = ws;
      ws.onopen = function () {
        if (rec.done) return;
        rec.open = true;
        if (rec.flush) rec.flush();
        if (rec.stopping) commitDictation(rec);
      };
      ws.onmessage = function (e) { handleRealtimeEvent(rec, JSON.parse(e.data)); };
      ws.onclose = function () { finishDictation(rec, !rec.open ? "Transcription unavailable" : rec.stopping ? null : "Connection lost"); };
    });
    Promise.all([captureP, socketP]).catch(function (err) {
      var msg;
      if (err && err.name === "NotAllowedError") msg = "Microphone access denied";
      else if (err && (err.name === "NotFoundError" || err.name === "NotReadableError")) msg = "Microphone unavailable";
      else if (err instanceof TypeError) msg = "Offline";
      else msg = (err && err.message) || "Transcription unavailable";
      finishDictation(rec, msg);
    });
  }

  // Level graph plus PCM capture. The worklet hands over Float32 blocks at the device rate;
  // they are resampled to 24 kHz, converted to Int16 and sent in 200 ms batches, or held until
  // the socket opens.
  function startCapture(rec, stream, waveStart) {
    var audioCtx = rec.audioCtx;
    var source = audioCtx.createMediaStreamSource(stream);
    var analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    var buf = new Uint8Array(analyser.fftSize);
    // newest first; seeded with the waiting wave's current shape so the handover is seamless
    var samples = [];
    var elapsedS = (performance.now() - waveStart) / 1000;
    for (var k0 = 0; k0 < 400; k0++) samples.push(waveLevel(k0, elapsedS));
    var lastSample = performance.now();
    var smoothed = 0;
    var barColor = C.text;
    var draw = function (now) {
      rec.raf = requestAnimationFrame(draw);
      analyser.getByteTimeDomainData(buf);
      var sum = 0;
      for (var i = 0; i < buf.length; i++) { var v = (buf[i] - 128) / 128; sum += v * v; }
      var level = Math.min(1, Math.sqrt(sum / buf.length) * 4);
      smoothed = level > smoothed ? level : smoothed * 0.7 + level * 0.3; // quick attack, soft decay
      while (now - lastSample >= LEVEL_MS) { samples.unshift(smoothed); samples.pop(); lastSample += LEVEL_MS; }
      // newest bar slides in from the right edge
      drawLevelBars(barColor, ((now - lastSample) / LEVEL_MS) * LEVEL_PITCH, function (k) { return samples[k] || 0; });
    };
    rec.raf = requestAnimationFrame(draw);

    var step = audioCtx.sampleRate / PCM_RATE;
    var carry = new Float32Array(0), frac = 0; // input samples not yet consumed, and the read position into them
    var queue = [], queued = 0;
    var flush = function () {
      if (!queued || !rec.open) return;
      var all = new Int16Array(queued), off = 0;
      queue.forEach(function (c) { all.set(c, off); off += c.length; });
      rec.ws.send(JSON.stringify({ type: "input_audio_buffer.append", audio: pcmBase64(all) }));
      rec.sent = true;
      queue = []; queued = 0;
    };
    rec.flush = flush;
    var pushPcm = function (block) {
      var input = new Float32Array(carry.length + block.length);
      input.set(carry); input.set(block, carry.length);
      var n = Math.max(0, Math.ceil((input.length - 1 - frac) / step));
      var out = new Int16Array(n);
      for (var j = 0; j < n; j++) {
        var p = frac + j * step, i = Math.floor(p), t = p - i;
        var s = input[i] * (1 - t) + input[i + 1] * t;
        out[j] = s <= -1 ? -32768 : s >= 1 ? 32767 : Math.round(s * 32767);
      }
      var next = frac + n * step, consumed = Math.floor(next);
      carry = input.slice(consumed); frac = next - consumed;
      queue.push(out); queued += n;
      if (queued >= PCM_RATE / 5) flush();
    };
    var attach = function (node) { source.connect(node); node.connect(audioCtx.destination); };
    var attachScriptProcessor = function () {
      var node = audioCtx.createScriptProcessor(4096, 1, 1);
      node.onaudioprocess = function (e) { pushPcm(e.inputBuffer.getChannelData(0)); };
      attach(node);
    };
    rec.workletP.then(function (ok) {
      if (rec.done || rec.stopping) return;
      var node;
      try { node = ok && new AudioWorkletNode(audioCtx, "huxa-pcm"); } catch (e) { node = null; }
      if (!node) { attachScriptProcessor(); return; }
      node.port.onmessage = function (e) { pushPcm(e.data); };
      attach(node);
    });
    audioCtx.resume();
    // A take started without a tap (the /quick link) can be left suspended by the browser
    rec.tapTimer = setTimeout(function () {
      if (audioCtx.state !== "suspended") return;
      rec.onTap = function () {
        document.removeEventListener("pointerdown", rec.onTap);
        setNeedsTap(false);
        if (!rec.closed) audioCtx.resume();
      };
      document.addEventListener("pointerdown", rec.onTap);
      setNeedsTap(true);
    }, 500);
  }

  function segmentFor(rec, itemId) {
    for (var i = 0; i < rec.segments.length; i++) if (rec.segments[i].id === itemId) return rec.segments[i];
    var seg = { id: itemId, text: "" };
    rec.segments.push(seg);
    return seg;
  }

  function liveTextOf(rec) {
    return rec.segments.map(function (s) { return s.text.trim(); }).filter(Boolean).join(" ");
  }

  function handleRealtimeEvent(rec, msg) {
    if (msg.type === "conversation.item.input_audio_transcription.delta") {
      segmentFor(rec, msg.item_id).text += msg.delta || "";
      setLiveText(liveTextOf(rec));
    } else if (msg.type === "conversation.item.input_audio_transcription.completed") {
      segmentFor(rec, msg.item_id).text = msg.transcript || "";
      setLiveText(liveTextOf(rec));
      if (rec.stopping) finishDictation(rec, null);
    } else if (msg.type === "error" || msg.type === "conversation.item.input_audio_transcription.failed") {
      // Mid-take errors are not fatal (the session closes the socket when they are); after
      // stop, settle for the live draft
      if (rec.stopping) finishDictation(rec, null);
      else console.warn("realtime", msg.error);
    }
  }

  function armRecordingLimit(rec) {
    rec.limit = setTimeout(function () {
      var left = PROMPT_S;
      setDictationPrompt(left);
      rec.countdown = setInterval(function () {
        left -= 1;
        if (left > 0) { setDictationPrompt(left); return; }
        clearInterval(rec.countdown);
        stopDictation(false);
      }, 1000);
    }, MAX_RECORD_MS);
  }

  function keepTalking() {
    var rec = recorderRef.current;
    if (!rec) return;
    clearInterval(rec.countdown);
    setDictationPrompt(null);
    armRecordingLimit(rec);
  }

  function stopDictation(cancel) {
    var rec = recorderRef.current;
    if (!rec || rec.stopping) return;
    // Nothing recorded before the mic is live, so stop and cancel both just close the bar
    if (cancel || !rec.recording) { rec.cancelled = true; finishDictation(rec, null); return; }
    rec.stopping = true;
    clearTimeout(rec.limit);
    clearInterval(rec.countdown);
    setDictationPrompt(null);
    cancelAnimationFrame(rec.raf);
    rec.stream.getTracks().forEach(function (t) { t.stop(); });
    rec.flush();
    rec.audioCtx.close();
    rec.closed = true;
    setDictation("transcribing");
    // Before the socket is open, onopen sends the held audio and commits
    if (rec.open) commitDictation(rec);
    else rec.finalTimer = setTimeout(function () { finishDictation(rec, "Transcription unavailable"); }, FINAL_WAIT_MS);
  }

  function commitDictation(rec) {
    clearTimeout(rec.finalTimer);
    if (!rec.sent) { finishDictation(rec, null); return; }
    rec.ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
    rec.finalTimer = setTimeout(function () { finishDictation(rec, null); }, FINAL_WAIT_MS);
  }

  // Tears everything down and hands the text over. Runs once per take, from stop, cancel,
  // the final transcript, a lost connection or a failed start.
  function finishDictation(rec, errMsg) {
    if (rec.done) return;
    rec.done = true;
    clearTimeout(rec.limit);
    clearInterval(rec.countdown);
    clearTimeout(rec.finalTimer);
    clearTimeout(rec.tapTimer);
    if (rec.onTap) document.removeEventListener("pointerdown", rec.onTap);
    setNeedsTap(false);
    cancelAnimationFrame(rec.raf);
    if (rec.stream) rec.stream.getTracks().forEach(function (t) { t.stop(); });
    if (!rec.closed) { rec.closed = true; rec.audioCtx.close(); }
    if (rec.ws) { rec.ws.onclose = null; rec.ws.onmessage = null; if (rec.ws.readyState < 2) rec.ws.close(); }
    if (recorderRef.current === rec) recorderRef.current = null;
    warmSession();
    setDictationPrompt(null);
    setDictation(null);
    setLiveText("");
    if (rec.cancelled) return;
    if (errMsg) showToastMsg(errMsg, "error");
    var text = liveTextOf(rec);
    if (text) rec.onText(text);
    else if (!errMsg) showToastMsg("Nothing heard", "error");
  }

  // Sending while dictating sends what has been heard so far: the take ends there and its live
  // text is appended to the field's value
  function withLiveText(value) {
    var rec = recorderRef.current;
    if (!rec) return value;
    var live = liveTextOf(rec);
    rec.cancelled = true;
    finishDictation(rec, null);
    return live ? appendText(value, live) : value;
  }

  // Quick log from the home screen: dictate, then save as an event straight away
  function quickLog(text) {
    var type = enabledCategories.some(function (c) { return c.key === "Event"; }) ? "Event" : (enabledCategories[0] || DEFAULT_CATEGORIES[0]).key;
    var event = { id: generateUUID(), client_timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), type: type, text: text, metrics: {}, meta: { version: 1 } };
    fetch(API_BASE + "/events", { method: "POST", headers: authHeaders(), body: JSON.stringify(event) })
      .then(function (res) {
        if (!res.ok) return res.json().catch(function () { return {}; }).then(function (body) { throw new Error(body.detail || "HTTP " + res.status); });
        setQuickLogged({ event: event, offline: false });
      })
      .catch(function (err) {
        if (err instanceof TypeError) { addToQueueFn("event", event); setQuickLogged({ event: event, offline: true }); return; }
        showToastMsg(err.message || "Network error", "error");
      });
  }

  // Leaving a screen mid-recording drops the take rather than inserting it somewhere else
  useEffect(function () { stopDictation(true); }, [screen]);

  // The /quick link: start a quick log when the app opens, and again each time it comes back
  // to the front on the home screen (a home screen app is often resumed, not reloaded)
  quickLogRef.current = quickLog;
  useEffect(function () {
    if (!QUICK_START || needsToken()) return;
    var start = function () {
      if (document.visibilityState !== "visible" || screen !== "idle" || recorderRef.current) return;
      setQuickLogged(null);
      startDictation(function (text) { quickLogRef.current(text); });
    };
    if (!quickStartedRef.current) { quickStartedRef.current = true; start(); }
    document.addEventListener("visibilitychange", start);
    return function () { document.removeEventListener("visibilitychange", start); };
  }, [token, authRequired, screen]);

  // Keep the newest words in view while the live transcript grows
  useEffect(function () {
    var el = liveInputRef.current;
    if (el && typeof el.scrollTop === "number") el.scrollTop = el.scrollHeight;
  }, [liveText]);

  function appendText(prev, text) {
    return prev && prev.trim() ? prev.replace(/\s+$/, "") + " " + text : text;
  }

  // Cancel (left), level graph, stop (right). Shows the waiting wave while the mic opens and
  // while the final transcript is on its way, and the "Still talking?" prompt at the time limit.
  function renderDictateBar(style) {
    if (dictation === "transcribing") {
      return <View style={[style, st.dictateBar]}><WaveBars color={C.muted} margin={0} /></View>;
    }
    return (
      <View style={[style, st.dictateBar]}>
        <TouchableOpacity style={st.dictateIconBtn} onPress={function () { stopDictation(true); }}><View style={st.dictateX}><View style={[st.dictateXBar, { transform: [{ rotate: "45deg" }] }]} /><View style={[st.dictateXBar, { transform: [{ rotate: "-45deg" }] }]} /></View></TouchableOpacity>
        {dictation === "opening" ? <WaveBars color={C.muted} margin={10} /> :
          dictationPrompt !== null ? (
            <View style={st.dictatePrompt}>
              <Text style={st.dictatePromptText}>Still talking? {dictationPrompt}</Text>
              <TouchableOpacity style={st.dictatePromptBtn} onPress={keepTalking}><Text style={st.dictatePromptBtnText}>Yes</Text></TouchableOpacity>
            </View>
          ) : <canvas ref={levelCanvasRef} style={{ flex: 1, minWidth: 0, height: 28, marginLeft: 10, marginRight: 10 }} />}
        <TouchableOpacity style={st.dictateIconBtn} onPress={function () { stopDictation(false); }}><View style={st.dictateStop} /></TouchableOpacity>
      </View>
    );
  }

  // A TextInput with a mic button in its right edge. While dictating the field stays, grows to
  // about DICTATE_LINES lines and shows the live transcript appended to its text, read-only,
  // with the dictate bar below it. The transcript is appended for real via onText at the end.
  function renderDictateInput(props, onText) {
    if (!DICTATION_SUPPORTED) return <GrowInput {...props} />;
    if (dictation) {
      return (
        <View style={st.dictateWrap}>
          <TextInput {...props} ref={liveInputRef} multiline editable={false} value={appendText(props.value, liveText)} placeholder="Listening..." style={[props.style, st.liveArea]} />
          {renderDictateBar(st.input)}
        </View>
      );
    }
    return (
      <View style={st.dictateWrap}>
        <GrowInput {...props} style={[props.style, { paddingRight: 48 }]} />
        <TouchableOpacity style={st.dictateMic} onPress={function () { startDictation(onText); }}><MicIcon color={C.muted} /></TouchableOpacity>
      </View>
    );
  }

  function confirmAction(title, message, onConfirm) {
    if (Platform.OS === "web") {
      // window.confirm doesn't work in the Tauri desktop webview, so use an in-app modal instead.
      setConfirmDialog({ title: title, message: message, onConfirm: onConfirm });
    } else {
      Alert.alert(title, message, [
        { text: "Cancel", style: "cancel" },
        { text: "Delete", style: "destructive", onPress: onConfirm },
      ]);
    }
  }

  function saveTokenFn() {
    var t = tokenInput.trim();
    if (t) {
      AsyncStorage.setItem("huxa_token", t);
      writeTokenCookie(t);
      setToken(t);
      showToastMsg("Token saved", "success");
      setScreen("idle");
    }
  }

  function saveColorProfile(key) {
    setColorProfile(key);
    AsyncStorage.setItem("huxa_color_profile", key);
  }

  function saveQueryEffort(key) {
    setQueryEffort(key);
    AsyncStorage.setItem("huxa_query_effort", key);
  }

  var enabledCategories = categories.filter(function (c) { return c.enabled; });

  function saveCategories(updated) {
    setCategories(updated);
    AsyncStorage.setItem("huxa_categories", JSON.stringify(updated));
    fetch(API_BASE + "/categories", { method: "PUT", headers: authHeaders(), body: JSON.stringify(updated) })
      .then(function (res) { if (!res.ok) return res.json().catch(function () { return {}; }).then(function (b) { throw new Error(b.detail || "HTTP " + res.status); }); })
      .catch(function (err) {
        if (err instanceof TypeError) { showToastMsg("Offline: will sync on next change", "error"); return; }
        showToastMsg(err.message || "Save failed", "error");
      });
  }

  function addCategory() {
    var name = newCategoryName.trim();
    if (!name) return;
    var exists = categories.some(function (c) { return c.key.toLowerCase() === name.toLowerCase(); });
    if (exists) { showToastMsg("Category already exists", "error"); return; }
    saveCategories(categories.concat([{ key: name, label: name, enabled: true }]));
    setNewCategoryName("");
  }

  function toggleCategory(key) {
    saveCategories(categories.map(function (c) {
      return c.key === key ? Object.assign({}, c, { enabled: !c.enabled }) : c;
    }));
  }

  function deleteCategory(key) {
    confirmAction("Delete Category", 'Delete "' + key + '"? Events already logged with it keep their type.', function () {
      saveCategories(categories.filter(function (c) { return c.key !== key; }));
    });
  }

  function moveCategoryUp(index) {
    if (index === 0) return;
    var updated = categories.slice();
    var tmp = updated[index - 1];
    updated[index - 1] = updated[index];
    updated[index] = tmp;
    saveCategories(updated);
  }

  function updateCategoryFields(catKey, newFields) {
    saveCategories(categories.map(function (c) {
      return c.key === catKey ? Object.assign({}, c, { fields: newFields }) : c;
    }));
  }

  function addFieldToCategory() {
    var label = newFieldLabel.trim();
    if (!label) return;
    var key = slugifyKey(label);
    if (!key) { showToastMsg("Invalid field name", "error"); return; }
    var cat = categories.find(function (c) { return c.key === editingCategoryKey; });
    if (!cat) return;
    var fields = cat.fields || [];
    if (fields.some(function (f) { return f.key === key; })) { showToastMsg("Field already exists", "error"); return; }
    updateCategoryFields(editingCategoryKey, fields.concat([{ key: key, label: label, type: newFieldType }]));
    setNewFieldLabel("");
  }

  function deleteField(fieldKey) {
    var cat = categories.find(function (c) { return c.key === editingCategoryKey; });
    if (!cat) return;
    confirmAction("Delete Field", "Delete this field? Values already logged stay in their events.", function () {
      updateCategoryFields(editingCategoryKey, (cat.fields || []).filter(function (f) { return f.key !== fieldKey; }));
    });
  }

  function toggleDurationField(fieldKey) {
    var cat = categories.find(function (c) { return c.key === editingCategoryKey; });
    if (!cat) return;
    updateCategoryFields(editingCategoryKey, (cat.fields || []).map(function (f) {
      return f.key === fieldKey ? Object.assign({}, f, { type: f.type === "duration" ? "number" : "duration" }) : f;
    }));
  }

  function moveFieldUp(index) {
    if (index === 0) return;
    var cat = categories.find(function (c) { return c.key === editingCategoryKey; });
    if (!cat) return;
    var updated = (cat.fields || []).slice();
    var tmp = updated[index - 1];
    updated[index - 1] = updated[index];
    updated[index] = tmp;
    updateCategoryFields(editingCategoryKey, updated);
  }

  function setComposeMetric(key, value) {
    var updated = Object.assign({}, composeMetrics);
    if (value === undefined) delete updated[key];
    else updated[key] = value;
    setComposeMetrics(updated);
  }

  // Sleep score and time asleep read off a Health app screenshot. Time asleep is rounded to
  // the duration picker's 15-minute steps.
  function fillFromSleepScreenshot() {
    ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.8 }).then(function (result) {
      if (result.canceled || !result.assets || result.assets.length === 0) return;
      var asset = result.assets[0];
      var name = asset.fileName || asset.uri.split("/").pop() || "screenshot.png";
      var formData = new FormData();
      setReadingScreenshot(true);
      var upload = Platform.OS === "web"
        ? fetch(asset.uri).then(function (r) { return r.blob(); }).then(function (blob) { formData.append("file", blob, name); })
        : Promise.resolve(formData.append("file", { uri: asset.uri, name: name, type: asset.mimeType || "image/jpeg" }));
      upload
        .then(function () { return fetch(API_BASE + "/events/sleep-screenshot", { method: "POST", headers: bearerHeader(), body: formData }); })
        .then(function (res) {
          return res.json().then(function (body) { if (!res.ok) throw new Error(body.detail || "HTTP " + res.status); return body; });
        })
        .then(function (r) {
          var filled = {};
          if (r.sleep_score !== null && r.sleep_score !== undefined) filled.sleep_score = String(r.sleep_score);
          if (r.sleep_hours) filled.sleep_hours = formatDuration(Math.round(r.sleep_hours * 4) / 4);
          if (Object.keys(filled).length === 0) { showToastMsg("No sleep score or time found in the image", "error"); return; }
          setComposeMetrics(function (prev) { return Object.assign({}, prev, filled); });
          showToastMsg("Filled from screenshot", "success");
        })
        .catch(function (err) { showToastMsg(err.message, "error"); })
        .then(function () { setReadingScreenshot(false); });
    });
  }

  function buildMetrics() {
    var cat = categories.find(function (c) { return c.key === selectedType; });
    var fields = (cat && cat.fields) || [];
    var m = {};
    fields.forEach(function (f) {
      var v = composeMetrics[f.key];
      if (v === undefined || v === null || v === "") return;
      if (f.type === "number") {
        var n = parseFloat(String(v).replace(",", "."));
        if (!isNaN(n)) m[f.key] = n;
        return;
      }
      if (f.type === "duration") {
        var p = String(v).split(":");
        var h = parseInt(p[0], 10);
        var mi = parseInt(p[1], 10);
        if (isNaN(h) && isNaN(mi)) return;
        m[f.key] = Math.round(((h || 0) + (mi || 0) / 60) * 100) / 100;
        return;
      }
      if (f.type === "text") {
        var t = String(v).trim();
        if (t) m[f.key] = t;
        return;
      }
      m[f.key] = v;
    });
    return m;
  }

  function needsToken() {
    return authRequired && !token;
  }

  function bearerHeader() {
    return token ? { Authorization: "Bearer " + token } : {};
  }

  function authHeaders() {
    return Object.assign({ "Content-Type": "application/json" }, bearerHeader());
  }

  function loadQueue() {
    AsyncStorage.getItem("huxa_queue").then(function (val) {
      try { setQueue(JSON.parse(val || "[]")); } catch (e) { setQueue([]); }
    });
  }

  function saveQueueItems(items) {
    AsyncStorage.setItem("huxa_queue", JSON.stringify(items));
    setQueue(items);
  }

  function addToQueueFn(kind, payload) {
    var items = queue.concat([{ id: generateUUID(), created_at: new Date().toISOString(), kind: kind, status: "pending", payload: payload }]);
    saveQueueItems(items);
  }

  function processQueueFn() {
    var items = queue.slice();
    var changed = false;
    var process = function (i) {
      if (i >= items.length) { if (changed) saveQueueItems(items); return; }
      var item = items[i];
      if (item.status !== "pending" && item.status !== "failed") { process(i + 1); return; }
      var endpoint = item.kind === "diary" ? "/diary" : item.kind === "feedback" ? "/reports" : "/events";
      fetch(API_BASE + endpoint, { method: "POST", headers: authHeaders(), body: JSON.stringify(item.payload) })
        .then(function (res) {
          if (!res.ok) throw new Error("HTTP " + res.status);
          items.splice(i, 1); changed = true; process(i);
        })
        .catch(function (err) {
          if (err instanceof TypeError) { if (changed) saveQueueItems(items); return; }
          item.status = "failed"; item.error = err.message; changed = true; process(i + 1);
        });
    };
    process(0);
  }

  var processQueueRef = useRef(processQueueFn);
  processQueueRef.current = processQueueFn;
  var queueRef = useRef(queue);
  queueRef.current = queue;

  function loadFeedbackList() {
    return fetch(API_BASE + "/reports", { headers: authHeaders() })
      .then(function (res) { if (!res.ok) throw new Error("HTTP " + res.status); return res.json(); })
      .then(function (data) { setFeedbackList(data); setFeedbackShowList(true); });
  }

  useEffect(function () {
    if (screen === "feedback" && !needsToken()) loadFeedbackList().catch(function () {});
  }, [screen]);

  useEffect(function () {
    var unsubNetInfo = NetInfo.addEventListener(function (state) {
      if (state.isConnected && queueRef.current.length > 0) {
        processQueueRef.current();
      }
    });
    var onAppState = function (nextState) {
      if (nextState === "active" && queueRef.current.length > 0) {
        processQueueRef.current();
      }
    };
    var sub = AppState.addEventListener("change", onAppState);
    return function () { unsubNetInfo(); sub.remove(); };
  }, []);

  function submitEvent(nextType) {
    var full = withLiveText(composeText);
    if (full !== composeText) setComposeText(full);
    var text = full.trim();
    var metrics = buildMetrics();
    if (!text && Object.keys(metrics).length === 0) { showToastMsg("Add text or fill in a field", "error"); return; }
    if (needsToken()) { setScreen("token"); return; }

    var isEditing = !!editingEventId;
    var eventId = isEditing ? editingEventId : generateUUID();
    var clientTs = composeDate.toISOString().replace(/\.\d{3}Z$/, "Z");
    var event = { id: eventId, client_timestamp: clientTs, type: selectedType, text: text, metrics: metrics, meta: { version: 1 } };

    setScreen("submitting");
    var url = isEditing ? API_BASE + "/events/" + eventId : API_BASE + "/events";
    fetch(url, { method: isEditing ? "PUT" : "POST", headers: authHeaders(), body: JSON.stringify(event) })
      .then(function (res) {
        if (!res.ok) return res.json().catch(function () { return {}; }).then(function (body) { throw new Error(body.detail || "HTTP " + res.status); });
        setEditingEventId(null);
        if (nextType) {
          showToastMsg("Logged", "success");
          setSelectedType(nextType); setComposeText(""); setComposeMetrics({}); setComposeDate(new Date()); setScreen("compose");
        } else {
          showToastMsg(isEditing ? "Updated" : "Logged", "success");
          if (isEditing) { setScreen("history"); doFetchHistory(historyTab, historyDate); }
          else { setScreen("idle"); }
        }
      })
      .catch(function (err) {
        if (err instanceof TypeError) { addToQueueFn("event", event); showToastMsg("Saved offline", "success"); setEditingEventId(null); setScreen("idle"); return; }
        showToastMsg(err.message || "Network error", "error"); setScreen("compose");
      });
  }

  function doFetchHistory(tab, date) {
    setHistoryLoading(true);
    if (tab === "events") {
      fetch(API_BASE + "/events?date=" + date, { headers: authHeaders() })
        .then(function (res) { if (!res.ok) throw new Error("HTTP " + res.status); return res.json(); })
        .then(function (data) { setHistoryEvents(data); setHistoryDiary(null); setHistoryLoading(false); })
        .catch(function (err) { showToastMsg(err.message, "error"); setHistoryLoading(false); });
    } else {
      fetch(API_BASE + "/diary/" + date, { headers: authHeaders() })
        .then(function (res) { if (res.status === 404) { setHistoryDiary(null); return null; } if (!res.ok) throw new Error("HTTP " + res.status); return res.json(); })
        .then(function (data) { setHistoryDiary(data); setHistoryEvents([]); setHistoryLoading(false); })
        .catch(function (err) { showToastMsg(err.message, "error"); setHistoryLoading(false); });
    }
  }

  function openHistory() {
    if (needsToken()) { setScreen("token"); return; }
    var d = todayStr(); setHistoryDate(d); setHistoryTab("events"); setScreen("history"); doFetchHistory("events", d);
  }

  function editEvent(ev) {
    var cat = categories.find(function (c) { return c.key === ev.type; });
    var m = ev.metrics || {};
    var stateMetrics = {};
    ((cat && cat.fields) || []).forEach(function (f) {
      if (m[f.key] === undefined) return;
      if (f.type === "duration" && typeof m[f.key] === "number") stateMetrics[f.key] = formatDuration(m[f.key]);
      else stateMetrics[f.key] = f.type === "number" ? String(m[f.key]) : m[f.key];
    });
    setComposeMetrics(stateMetrics);
    setEditingEventId(ev.id); setSelectedType(ev.type); setComposeText(ev.text); setComposeDate(new Date(ev.client_timestamp)); setScreen("compose");
  }

  function deleteEvent(ev, onDone) {
    confirmAction("Delete Event", "Are you sure you want to delete this event?", function () {
      fetch(API_BASE + "/events/" + ev.id, { method: "DELETE", headers: authHeaders() })
        .then(function (res) { if (!res.ok) throw new Error("HTTP " + res.status); showToastMsg("Deleted", "success"); if (onDone) onDone(); doFetchHistory(historyTab, historyDate); })
        .catch(function (err) { showToastMsg(err.message, "error"); });
    });
  }

  function deleteDiary(date) {
    confirmAction("Delete Diary", "Are you sure you want to delete this diary entry?", function () {
      fetch(API_BASE + "/diary/" + date, { method: "DELETE", headers: authHeaders() })
        .then(function (res) { if (!res.ok) throw new Error("HTTP " + res.status); showToastMsg("Deleted", "success"); doFetchHistory(historyTab, historyDate); })
        .catch(function (err) { showToastMsg(err.message, "error"); });
    });
  }

  function startDiary(date) {
    setDiaryDate(date); setDiaryAnswers({}); setDiaryStep(0); setScreen("diary-loading");
    Promise.all([
      fetch(API_BASE + "/diary/" + date, { headers: authHeaders() }),
      fetch(API_BASE + "/diary/" + date + "/summary", { headers: authHeaders() }),
    ]).then(function (results) {
      var entryRes = results[0], summaryRes = results[1];
      var hasExisting = false;
      var handleEntry = entryRes.ok ? entryRes.json() : Promise.resolve(null);
      var handleSummary = summaryRes.ok ? summaryRes.json() : Promise.resolve(null);
      return Promise.all([handleEntry, handleSummary]);
    }).then(function (data) {
      var entryData = data[0], summaryData = data[1];
      if (entryData && entryData.answers) {
        setDiaryAnswers(entryData.answers);
        setDiaryHasExisting(Object.keys(entryData.answers).length > 0);
      } else {
        setDiaryHasExisting(false);
      }
      setDiarySummary(summaryData ? summaryData.summary : "No events logged for this date.");
      setScreen("diary-summary");
    }).catch(function (err) {
      if (err instanceof TypeError) { setDiarySummary("Offline"); setDiaryHasExisting(false); setScreen("diary-summary"); return; }
      showToastMsg(err.message, "error"); setScreen("idle");
    });
  }

  function setDiaryAnswer(key, value) {
    var updated = Object.assign({}, diaryAnswers);
    updated[key] = value;
    setDiaryAnswers(updated);
  }

  function saveDiary() {
    setScreen("submitting");
    fetch(API_BASE + "/diary", { method: "POST", headers: authHeaders(), body: JSON.stringify({ date: diaryDate, answers: diaryAnswers }) })
      .then(function (res) { if (!res.ok) return res.json().catch(function () { return {}; }).then(function (b) { throw new Error(b.detail || "HTTP " + res.status); }); showToastMsg("Diary saved", "success"); setScreen("idle"); })
      .catch(function (err) {
        if (err instanceof TypeError) { addToQueueFn("diary", { date: diaryDate, answers: diaryAnswers }); showToastMsg("Diary saved offline", "success"); setScreen("idle"); return; }
        showToastMsg(err.message, "error"); setScreen("diary-review");
      });
  }

  function submitQuery() {
    var full = withLiveText(queryText);
    if (full !== queryText) setQueryText(full);
    var q = full.trim();
    if (!q) return;
    if (needsToken()) { setScreen("token"); return; }
    setQueryLoading(true);
    setQueryAnswer("");
    fetch(API_BASE + "/query", { method: "POST", headers: authHeaders(), body: JSON.stringify({ question: q, effort: queryEffort }) })
      .then(function (res) { if (!res.ok) return res.json().catch(function () { return {}; }).then(function (b) { throw new Error(b.detail || "HTTP " + res.status); }); return res.json(); })
      .then(function (data) { setQueryAnswer(data.answer); setQueryLoading(false); })
      .catch(function (err) { setQueryAnswer("Error: " + (err.message || "Network error")); setQueryLoading(false); });
  }

  function renderScaleGrid(questionKey, min, max, onSelect) {
    var current = diaryAnswers[questionKey];
    var buttons = [];
    for (var i = min; i <= max; i++) {
      (function (val) {
        buttons.push(
          <TouchableOpacity key={val} style={[st.scaleBtn, current === val && st.scaleBtnSelected]} onPress={function () { setDiaryAnswer(questionKey, val); if (onSelect) setTimeout(onSelect, 200); }}>
            <Text style={[st.scaleBtnText, current === val && st.scaleBtnTextSelected]}>{val}</Text>
          </TouchableOpacity>
        );
      })(i);
    }
    var rows = [];
    for (var r = 0; r < buttons.length; r += 5) {
      rows.push(<View key={r} style={st.scaleRow}>{buttons.slice(r, r + 5)}</View>);
    }
    return <View style={st.scaleGrid}>{rows}</View>;
  }

  function renderToast() {
    if (!toast) return null;
    return <View style={[st.toast, toast.type === "success" ? st.toastSuccess : st.toastError]}><Text style={st.toastText}>{toast.msg}</Text></View>;
  }

  function renderConfirm() {
    if (!confirmDialog) return null;
    return (
      <View style={st.confirmOverlay}>
        <View style={st.confirmBox}>
          <Text style={st.confirmTitle}>{confirmDialog.title}</Text>
          <Text style={st.confirmMessage}>{confirmDialog.message}</Text>
          <View style={st.confirmRow}>
            <TouchableOpacity style={st.btnBack} onPress={function () { setConfirmDialog(null); }}><Text style={st.btnBackText}>Cancel</Text></TouchableOpacity>
            <TouchableOpacity style={[st.btnSubmit, { backgroundColor: C.error }]} onPress={function () { var onConfirm = confirmDialog.onConfirm; setConfirmDialog(null); onConfirm(); }}><Text style={st.btnSubmitText}>Delete</Text></TouchableOpacity>
          </View>
        </View>
      </View>
    );
  }

  // --- IDLE ---
  if (screen === "idle") {
    return (
      <SafeAreaView style={st.container}>
        <StatusBar barStyle={C.statusBar} />
        <TouchableOpacity onPress={function () { setScreen("idle"); }} onLongPress={function () { setFeedbackPrevScreen(screen); setFeedbackType("feature"); setFeedbackText(""); setFeedbackImage(null); setScreen("feedback"); }}><Text style={st.title}>HuXa</Text></TouchableOpacity>
        <View style={st.idleButtons}>
          <TouchableOpacity style={st.btn} onPress={function () { if (needsToken()) setScreen("token"); else setScreen("category"); }}><Text style={st.btnText}>Log</Text></TouchableOpacity>
          <TouchableOpacity style={[st.btn, st.btnSecondary]} onPress={function () { if (needsToken()) setScreen("token"); else startDiary(todayStr()); }}><Text style={st.btnText}>Diary</Text></TouchableOpacity>
          <TouchableOpacity style={[st.btn, st.btnSecondary]} onPress={openHistory}><Text style={st.btnText}>History</Text></TouchableOpacity>
          <TouchableOpacity style={[st.btn, st.btnSecondary]} onPress={function () { if (needsToken()) setScreen("token"); else { setQueryText(""); setQueryAnswer(""); setScreen("query"); } }}><Text style={st.btnText}>Ask HuXa</Text></TouchableOpacity>
          {DICTATION_SUPPORTED && (dictation ? renderDictateBar([st.btn, st.btnSecondary, st.quickLogBar]) :
            <TouchableOpacity style={[st.btn, st.btnSecondary, st.quickLogBtn]} onPress={function () { if (needsToken()) setScreen("token"); else { setQuickLogged(null); startDictation(quickLog); } }}><MicIcon color={C.text} /><Text style={st.btnText}>Quick log</Text></TouchableOpacity>)}
          {queue.length > 0 && <TouchableOpacity style={[st.btn, { backgroundColor: C.input }]} onPress={function () { setScreen("queue"); }}><Text style={st.btnText}>{queue.length} pending</Text></TouchableOpacity>}
        </View>
        {dictation && (
          <View style={[st.summaryBox, { marginTop: 16, marginBottom: 0 }]}>
            <Text style={st.labelSmall}>{dictation === "transcribing" ? "Finishing" : needsTap ? "Tap anywhere to start" : "Listening"}</Text>
            <Text style={st.summaryText}>{liveText || "..."}</Text>
          </View>
        )}
        {dictation && dictation !== "transcribing" && !needsTap && (
          <TouchableOpacity style={st.quickStopBtn} onPress={function () { stopDictation(false); }}>
            <View style={st.quickStopSquare} />
            <Text style={st.btnText}>Stop and save</Text>
          </TouchableOpacity>
        )}
        {quickLogged && (
          <View style={[st.summaryBox, { marginTop: 16, marginBottom: 0 }]}>
            <Text style={st.labelSmall}>{quickLogged.offline ? "Saved offline as " + quickLogged.event.type : "Logged as " + quickLogged.event.type}</Text>
            <Text style={st.summaryText}>{quickLogged.event.text}</Text>
            <View style={st.row}>
              <TouchableOpacity style={st.btnBack} onPress={function () { setQuickLogged(null); }}><Text style={st.btnBackText}>Done</Text></TouchableOpacity>
              {!quickLogged.offline && <TouchableOpacity style={st.btnSubmit} onPress={function () { var ev = quickLogged.event; setQuickLogged(null); editEvent(ev); }}><Text style={st.btnSubmitText}>Edit</Text></TouchableOpacity>}
            </View>
          </View>
        )}
        <TouchableOpacity style={st.settingsBtn} onPress={function () { setTokenInput(token); setScreen("token"); }}><Text style={st.settingsBtnText}>Settings</Text></TouchableOpacity>
        <TouchableOpacity style={st.versionBtn} activeOpacity={1} onLongPress={function () { setScreen("tetris"); }}><Text style={st.version}>v{APP_VERSION}</Text></TouchableOpacity>
        {renderToast()}
        {renderConfirm()}
      </SafeAreaView>
    );
  }

  // --- QUEUE ---
  if (screen === "queue") {
    var removeFromQueue = function (id) {
      confirmAction("Remove", "Remove this item from the queue?", function () {
        saveQueueItems(queue.filter(function (q) { return q.id !== id; }));
      });
    };
    return (
      <SafeAreaView style={st.container}>
        <TouchableOpacity onPress={function () { setScreen("idle"); }} onLongPress={function () { setFeedbackPrevScreen(screen); setFeedbackType("feature"); setFeedbackText(""); setFeedbackImage(null); setScreen("feedback"); }}><Text style={st.title}>HuXa</Text></TouchableOpacity>
        <Text style={st.label}>Pending Events ({queue.length})</Text>
        <ScrollView style={st.historyScroll} contentContainerStyle={st.historyScrollContent}>
          {queue.map(function (item) {
            var d = new Date(item.created_at);
            var time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
            var date = d.toLocaleDateString();
            var label = item.kind === "diary" ? "Diary" : (item.payload && item.payload.type ? item.payload.type : "Event");
            var detail = item.kind === "diary"
              ? (item.payload && item.payload.date ? item.payload.date : "")
              : (item.payload && item.payload.text ? item.payload.text : "");
            return (
              <View key={item.id} style={st.eventCard}>
                <View style={st.eventHeader}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <View style={st.badge}><Text style={st.badgeText}>{label}</Text></View>
                    {item.status === "failed" && <View style={[st.badge, { backgroundColor: C.error }]}><Text style={st.badgeText}>Failed</Text></View>}
                  </View>
                  <Text style={st.eventTime}>{date} {time}</Text>
                </View>
                <Text style={st.eventText} numberOfLines={2}>{detail}</Text>
                {item.error && <Text style={{ color: C.error, fontSize: 12, marginTop: 4 }}>{item.error}</Text>}
                <TouchableOpacity style={st.editBtn} onPress={function () { removeFromQueue(item.id); }}>
                  <Text style={st.editBtnText}>Remove</Text>
                </TouchableOpacity>
              </View>
            );
          })}
          {queue.length === 0 && <Text style={st.emptyText}>Queue is empty</Text>}
        </ScrollView>
        <View style={[st.row, { marginBottom: 20 }]}>
          <TouchableOpacity style={st.btnBack} onPress={function () { setScreen("idle"); }}><Text style={st.btnBackText}>Back</Text></TouchableOpacity>
          <TouchableOpacity style={st.btnSubmit} onPress={function () { processQueueFn(); showToastMsg("Syncing...", "success"); }}><Text style={st.btnSubmitText}>Sync All</Text></TouchableOpacity>
        </View>
        {renderToast()}
        {renderConfirm()}
      </SafeAreaView>
    );
  }

  // --- SETTINGS ---
  if (screen === "token") {
    return (
      <SafeAreaView style={st.container}>
        <TouchableOpacity onPress={function () { setScreen("idle"); }} onLongPress={function () { setFeedbackPrevScreen(screen); setFeedbackType("feature"); setFeedbackText(""); setFeedbackImage(null); setScreen("feedback"); }}><Text style={st.title}>HuXa</Text></TouchableOpacity>
        <Text style={st.label}>Settings</Text>
        <Text style={st.settingsSectionLabel}>API Token</Text>
        <TextInput style={st.input} placeholder="Bearer token" placeholderTextColor={C.muted} value={tokenInput} onChangeText={setTokenInput} autoCapitalize="none" autoCorrect={false} onSubmitEditing={saveTokenFn} returnKeyType="done" />
        {!authRequired && <Text style={st.settingsHint}>Not needed: this server runs without authentication.</Text>}
        <Text style={st.settingsSectionLabel}>Color Profile</Text>
        <View style={st.profileRow}>
          {PROFILE_KEYS.map(function (key) {
            var isAuto = key === "auto";
            var resolved = isAuto ? resolveProfile("auto", osScheme) : key;
            var prof = COLOR_PROFILES[resolved];
            var isActive = key === colorProfile;
            var label = isAuto ? "Auto" : prof.name;
            return (
              <TouchableOpacity key={key} style={[st.profileBtn, { backgroundColor: prof.surface }, isActive ? st.profileBtnActive : null]} onPress={function () { saveColorProfile(key); }}>
                {isAuto
                  ? <View style={{ flexDirection: "row", marginBottom: 4 }}>
                      <View style={[st.profileSwatch, { backgroundColor: COLOR_PROFILES.dark.bg, borderColor: prof.muted, width: 12, height: 24, borderRadius: 0, borderTopLeftRadius: 12, borderBottomLeftRadius: 12, marginBottom: 0 }]} />
                      <View style={[st.profileSwatch, { backgroundColor: COLOR_PROFILES.light.bg, borderColor: prof.muted, width: 12, height: 24, borderRadius: 0, borderTopRightRadius: 12, borderBottomRightRadius: 12, marginBottom: 0, borderLeftWidth: 0 }]} />
                    </View>
                  : <View style={[st.profileSwatch, { backgroundColor: prof.accent, borderColor: prof.muted }]} />
                }
                <Text style={[st.profileBtnText, { color: prof.text }]}>{label}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
        <View style={st.row}>
          <TouchableOpacity style={st.btnBack} onPress={function () { setScreen("idle"); }}><Text style={st.btnBackText}>Back</Text></TouchableOpacity>
          <TouchableOpacity style={st.btnSubmit} onPress={saveTokenFn}><Text style={st.btnSubmitText}>Save</Text></TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  // --- CATEGORY ---
  if (screen === "category") {
    return (
      <SafeAreaView style={st.container}>
        <TouchableOpacity onPress={function () { setScreen("idle"); }} onLongPress={function () { setFeedbackPrevScreen(screen); setFeedbackType("feature"); setFeedbackText(""); setFeedbackImage(null); setScreen("feedback"); }}><Text style={st.title}>HuXa</Text></TouchableOpacity>
        <Text style={st.label}>Category</Text>
        <View style={st.categoryGrid}>
          {enabledCategories.map(function (cat) {
            return <TouchableOpacity key={cat.key} style={st.categoryBtn} onPress={function () { setEditingEventId(null); setSelectedType(cat.key); setComposeText(""); setComposeMetrics({}); setComposeDate(new Date()); setScreen("compose"); }}><Text style={st.categoryBtnText}>{cat.label}</Text></TouchableOpacity>;
          })}
        </View>
        <TouchableOpacity style={st.manageLink} onPress={function () { setNewCategoryName(""); setScreen("categories-manage"); }}><Text style={st.manageLinkText}>Manage Categories</Text></TouchableOpacity>
        <View style={{ height: 12 }} />
        <View style={st.halfRow}><TouchableOpacity style={st.btnBack} onPress={function () { setScreen("idle"); }}><Text style={st.btnBackText}>Back</Text></TouchableOpacity></View>
      </SafeAreaView>
    );
  }

  // --- MANAGE CATEGORIES ---
  if (screen === "categories-manage") {
    return (
      <SafeAreaView style={st.container}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, width: "100%" }}>
          <TouchableOpacity onPress={function () { setScreen("idle"); }} onLongPress={function () { setFeedbackPrevScreen(screen); setFeedbackType("feature"); setFeedbackText(""); setFeedbackImage(null); setScreen("feedback"); }}><Text style={st.title}>HuXa</Text></TouchableOpacity>
          <Text style={st.label}>Manage Categories</Text>
          <ScrollView style={st.historyScroll} contentContainerStyle={st.historyScrollContent} keyboardShouldPersistTaps="handled">
            {categories.map(function (cat, index) {
              return (
                <View key={cat.key} style={st.categoryManageRow}>
                  <TouchableOpacity style={st.categoryMoveBtn} onPress={function () { moveCategoryUp(index); }}><Text style={st.categoryMoveBtnText}>{"▲"}</Text></TouchableOpacity>
                  <TouchableOpacity style={{ flex: 1 }} onPress={function () { setEditingCategoryKey(cat.key); setNewFieldLabel(""); setNewFieldType("scale"); setScreen("category-fields"); }}>
                    <Text style={[st.categoryManageLabel, { flex: 0 }, !cat.enabled && st.categoryManageLabelOff]}>{cat.label}</Text>
                    <Text style={st.fieldCountText}>{(cat.fields || []).length + (((cat.fields || []).length === 1) ? " field ›" : " fields ›")}</Text>
                  </TouchableOpacity>
                  <Switch value={cat.enabled} onValueChange={function () { toggleCategory(cat.key); }} trackColor={{ false: C.input, true: C.accent }} thumbColor="#fff" />
                  <TouchableOpacity style={st.categoryMoveBtn} onPress={function () { deleteCategory(cat.key); }}><Text style={[st.categoryMoveBtnText, { color: C.error }]}>{"✕"}</Text></TouchableOpacity>
                </View>
              );
            })}
            <TextInput style={[st.input, { marginTop: 8 }]} placeholder="New category name" placeholderTextColor={C.muted} value={newCategoryName} onChangeText={setNewCategoryName} onSubmitEditing={addCategory} returnKeyType="done" />
            <TouchableOpacity style={[st.btnSubmit, { flex: 0 }]} onPress={addCategory}><Text style={st.btnSubmitText}>Add Category</Text></TouchableOpacity>
          </ScrollView>
          <View style={[st.halfRow, { marginBottom: 20 }]}><TouchableOpacity style={st.btnBack} onPress={function () { setScreen("category"); }}><Text style={st.btnBackText}>Back</Text></TouchableOpacity></View>
        </KeyboardAvoidingView>
        {renderToast()}
        {renderConfirm()}
      </SafeAreaView>
    );
  }

  // --- CATEGORY FIELDS ---
  if (screen === "category-fields") {
    var editingCat = categories.find(function (c) { return c.key === editingCategoryKey; });
    var catFields = (editingCat && editingCat.fields) || [];
    return (
      <SafeAreaView style={st.container}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, width: "100%" }}>
          <TouchableOpacity onPress={function () { setScreen("idle"); }} onLongPress={function () { setFeedbackPrevScreen(screen); setFeedbackType("feature"); setFeedbackText(""); setFeedbackImage(null); setScreen("feedback"); }}><Text style={st.title}>HuXa</Text></TouchableOpacity>
          <Text style={st.label}>{(editingCat ? editingCat.label : "?") + " Fields"}</Text>
          <ScrollView style={st.historyScroll} contentContainerStyle={st.historyScrollContent} keyboardShouldPersistTaps="handled">
            {catFields.map(function (f, index) {
              return (
                <View key={f.key} style={st.categoryManageRow}>
                  <TouchableOpacity style={st.categoryMoveBtn} onPress={function () { moveFieldUp(index); }}><Text style={st.categoryMoveBtnText}>{"▲"}</Text></TouchableOpacity>
                  <View style={{ flex: 1 }}>
                    <Text style={[st.categoryManageLabel, { flex: 0 }]}>{f.label}</Text>
                    {f.type === "number" || f.type === "duration"
                      ? <TouchableOpacity onPress={function () { toggleDurationField(f.key); }}><Text style={st.fieldCountText}>{fieldTypeLabel(f.type) + " (tap for " + fieldTypeLabel(f.type === "number" ? "duration" : "number") + ")"}</Text></TouchableOpacity>
                      : <Text style={st.fieldCountText}>{fieldTypeLabel(f.type)}</Text>}
                  </View>
                  <TouchableOpacity style={st.categoryMoveBtn} onPress={function () { deleteField(f.key); }}><Text style={[st.categoryMoveBtnText, { color: C.error }]}>{"✕"}</Text></TouchableOpacity>
                </View>
              );
            })}
            {catFields.length === 0 && <Text style={[st.emptyText, { marginBottom: 12 }]}>No fields yet. Fields show up as inputs when logging this category, and their values are stored as metrics on the event.</Text>}
            <TextInput style={[st.input, { marginTop: 8 }]} placeholder="New field name" placeholderTextColor={C.muted} value={newFieldLabel} onChangeText={setNewFieldLabel} onSubmitEditing={addFieldToCategory} returnKeyType="done" />
            <View style={{ flexDirection: "row", gap: 8, width: "100%", marginBottom: 12 }}>
              {FIELD_TYPES.map(function (t) {
                var active = newFieldType === t.key;
                return <TouchableOpacity key={t.key} style={[st.fieldTypePill, active && st.fieldTypePillActive]} onPress={function () { setNewFieldType(t.key); }}><Text style={[st.fieldTypePillText, active && st.fieldTypePillTextActive]}>{t.label}</Text></TouchableOpacity>;
              })}
            </View>
            <TouchableOpacity style={[st.btnSubmit, { flex: 0 }]} onPress={addFieldToCategory}><Text style={st.btnSubmitText}>Add Field</Text></TouchableOpacity>
          </ScrollView>
          <View style={[st.halfRow, { marginBottom: 20 }]}><TouchableOpacity style={st.btnBack} onPress={function () { setScreen("categories-manage"); }}><Text style={st.btnBackText}>Back</Text></TouchableOpacity></View>
        </KeyboardAvoidingView>
        {renderToast()}
        {renderConfirm()}
      </SafeAreaView>
    );
  }

  // --- COMPOSE ---
  if (screen === "compose") {
    var composeCat = categories.find(function (c) { return c.key === selectedType; });
    var composeFields = (composeCat && composeCat.fields) || [];
    var renderComposeField = function (f) {
      if (f.type === "scale") {
        var cur = composeMetrics[f.key];
        var rows = [];
        for (var r = 1; r <= 10; r += 5) {
          rows.push(
            <View key={r} style={st.scaleRow}>
              {[0, 1, 2, 3, 4].map(function (i) {
                var val = r + i;
                return (
                  <TouchableOpacity key={val} style={[st.scaleBtn, cur === val && st.scaleBtnSelected]} onPress={function () { setComposeMetric(f.key, cur === val ? undefined : val); }}>
                    <Text style={[st.scaleBtnText, cur === val && st.scaleBtnTextSelected]}>{val}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          );
        }
        return <View key={f.key} style={st.composeFieldBlock}><Text style={st.labelSmall}>{f.label}</Text><View style={st.scaleGrid}>{rows}</View></View>;
      }
      if (f.type === "boolean") {
        var bv = composeMetrics[f.key];
        return (
          <View key={f.key} style={st.composeFieldBlock}>
            <Text style={st.labelSmall}>{f.label}</Text>
            <View style={st.scaleRow}>
              <TouchableOpacity style={[st.scaleBtn, bv === true && st.scaleBtnSelected]} onPress={function () { setComposeMetric(f.key, bv === true ? undefined : true); }}><Text style={[st.scaleBtnText, bv === true && st.scaleBtnTextSelected]}>Yes</Text></TouchableOpacity>
              <TouchableOpacity style={[st.scaleBtn, bv === false && st.scaleBtnSelected]} onPress={function () { setComposeMetric(f.key, bv === false ? undefined : false); }}><Text style={[st.scaleBtnText, bv === false && st.scaleBtnTextSelected]}>No</Text></TouchableOpacity>
            </View>
          </View>
        );
      }
      if (f.type === "number") {
        return <View key={f.key} style={st.composeFieldBlock}><Text style={st.labelSmall}>{f.label}</Text><TextInput style={[st.input, { marginBottom: 0 }]} placeholder="0" placeholderTextColor={C.muted} value={composeMetrics[f.key] !== undefined ? String(composeMetrics[f.key]) : ""} onChangeText={function (t) { setComposeMetric(f.key, t); }} keyboardType="decimal-pad" /></View>;
      }
      if (f.type === "duration") {
        var dur = String(composeMetrics[f.key] || ":").split(":");
        var setDur = function (h, mi) { setComposeMetric(f.key, h === "" && mi === "" ? undefined : h + ":" + mi); };
        var durBtn = function (label, on, onPress) {
          return <TouchableOpacity key={label} style={[st.scaleBtn, on && st.scaleBtnSelected]} onPress={onPress}><Text style={[st.scaleBtnText, on && st.scaleBtnTextSelected]}>{label}</Text></TouchableOpacity>;
        };
        var hourRow = function (from) {
          return (
            <View key={from} style={st.scaleRow}>
              {[0, 1, 2, 3, 4, 5].map(function (i) {
                var h = String(from + i);
                return durBtn(h, dur[0] === h, function () { setDur(dur[0] === h ? "" : h, dur[1] || ""); });
              })}
            </View>
          );
        };
        return (
          <View key={f.key} style={st.composeFieldBlock}>
            <Text style={st.labelSmall}>{f.label}</Text>
            <View style={st.scaleGrid}>
              {hourRow(1)}
              {hourRow(7)}
              <View style={st.scaleRow}>
                {["00", "15", "30", "45"].map(function (mi) {
                  return durBtn(":" + mi, dur[1] === mi, function () { setDur(dur[0], dur[1] === mi ? "" : mi); });
                })}
              </View>
            </View>
          </View>
        );
      }
      return <View key={f.key} style={st.composeFieldBlock}><Text style={st.labelSmall}>{f.label}</Text><TextInput style={[st.input, { marginBottom: 0 }]} placeholder="..." placeholderTextColor={C.muted} value={composeMetrics[f.key] || ""} onChangeText={function (t) { setComposeMetric(f.key, t); }} /></View>;
    };
    return (
      <SafeAreaView style={st.container}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, width: "100%" }}>
          <ScrollView style={st.scroll} contentContainerStyle={[st.scrollContent, st.scrollGutter]} keyboardShouldPersistTaps="handled">
            <TouchableOpacity onPress={function () { setScreen("idle"); }} onLongPress={function () { setFeedbackPrevScreen(screen); setFeedbackType("feature"); setFeedbackText(""); setFeedbackImage(null); setScreen("feedback"); }}><Text style={st.title}>HuXa</Text></TouchableOpacity>
            <Text style={st.label}>{editingEventId ? "Edit " : "New "}{selectedType}</Text>
            <View style={st.datePickerRow}>
              <TouchableOpacity onPress={function () { setComposeDate(shiftDate(composeDate, -1)); }}><Text style={st.dateArrowLeft}>{"\u25C0"}</Text></TouchableOpacity>
              {Platform.OS === "web" ? <WebDateInput colors={C} value={composeDate} mode="date" onChange={function (e, date) { if (date) setComposeDate(date); }} /> : <DateTimePicker value={composeDate} mode="date" display="compact" themeVariant="dark" onChange={function (e, date) { if (date) setComposeDate(date); }} />}
              <TouchableOpacity onPress={function () { setComposeDate(shiftDate(composeDate, 1)); }}><Text style={st.dateArrowRight}>{"\u25B6"}</Text></TouchableOpacity>
              {Platform.OS === "web" ? <WebDateInput colors={C} value={composeDate} mode="time" onChange={function (e, date) { if (date) setComposeDate(date); }} /> : <DateTimePicker value={composeDate} mode="time" display="compact" themeVariant="dark" onChange={function (e, date) { if (date) setComposeDate(date); }} />}
            </View>
            {composeFields.some(function (f) { return f.key === "sleep_score" || f.key === "sleep_hours"; }) && (
              <View style={st.row}>
                <TouchableOpacity style={st.btnBack} disabled={readingScreenshot} onPress={fillFromSleepScreenshot}><Text style={st.btnBackText}>{readingScreenshot ? "Reading screenshot..." : "Fill from Health screenshot"}</Text></TouchableOpacity>
              </View>
            )}
            {composeFields.map(renderComposeField)}
            {renderDictateInput({ style: [st.input, st.textArea], placeholder: composeFields.length > 0 ? "Any comments?" : "What happened?", placeholderTextColor: C.muted, value: composeText, onChangeText: setComposeText, multiline: true, numberOfLines: 3 },
              function (t) { setComposeText(function (prev) { return appendText(prev, t); }); })}
            <View style={st.row}>
              <TouchableOpacity style={st.btnBack} onPress={function () { if (editingEventId) { setEditingEventId(null); setScreen("history"); doFetchHistory(historyTab, historyDate); } else setScreen("category"); }}><Text style={st.btnBackText}>Back</Text></TouchableOpacity>
              <TouchableOpacity style={st.btnSubmit} onPress={function () { submitEvent(null); }}><Text style={st.btnSubmitText}>Submit</Text></TouchableOpacity>
            </View>
            {editingEventId && (
              <View style={st.row}>
                <TouchableOpacity style={[st.btnBack, { borderColor: C.error }]} onPress={function () { deleteEvent({ id: editingEventId }, function () { setEditingEventId(null); setScreen("history"); }); }}><Text style={[st.btnBackText, { color: C.error }]}>Delete</Text></TouchableOpacity>
              </View>
            )}
            {!editingEventId && (
              <View style={st.submitNewSection}>
                <Text style={st.labelSmall}>Submit & log another</Text>
                <View style={st.categoryGrid}>
                  {enabledCategories.map(function (cat) { return <TouchableOpacity key={cat.key} style={st.categoryBtn} onPress={function () { submitEvent(cat.key); }}><Text style={st.categoryBtnText}>{cat.label}</Text></TouchableOpacity>; })}
                </View>
              </View>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
        {renderToast()}
        {renderConfirm()}
      </SafeAreaView>
    );
  }

  // --- SUBMITTING ---
  if (screen === "submitting") {
    return <SafeAreaView style={st.container}><Text style={st.label}>Submitting...</Text></SafeAreaView>;
  }

  // --- QUERY ---
  if (screen === "query") {
    return (
      <SafeAreaView style={st.container}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, width: "100%" }}>
          <ScrollView style={st.scroll} contentContainerStyle={[st.scrollContent, st.scrollGutter]} keyboardShouldPersistTaps="handled">
            <TouchableOpacity onPress={function () { setScreen("idle"); }} onLongPress={function () { setFeedbackPrevScreen(screen); setFeedbackType("feature"); setFeedbackText(""); setFeedbackImage(null); setScreen("feedback"); }}><Text style={st.title}>HuXa</Text></TouchableOpacity>
            <Text style={st.label}>Ask HuXa</Text>
            {renderDictateInput({ style: [st.input, st.textArea], placeholder: "e.g. How many events this week?", placeholderTextColor: C.muted, value: queryText, onChangeText: setQueryText, multiline: true, numberOfLines: 3, blurOnSubmit: true, returnKeyType: "send", onSubmitEditing: submitQuery },
              function (t) { setQueryText(function (prev) { return appendText(prev, t); }); })}
            <View style={st.row}>
              {QUERY_EFFORTS.map(function (e) {
                return (
                  <TouchableOpacity key={e.key} style={[st.btnSubmit, queryEffort === e.key ? {} : { backgroundColor: C.surface }]} onPress={function () { saveQueryEffort(e.key); }}><Text style={st.btnSubmitText}>{e.label}</Text></TouchableOpacity>
                );
              })}
            </View>
            <Text style={[st.emptyText, { marginTop: 6, marginBottom: 12 }]}>{QUERY_EFFORTS.filter(function (e) { return e.key === queryEffort; })[0].hint}</Text>
            <View style={st.row}>
              <TouchableOpacity style={st.btnBack} onPress={function () { setScreen("idle"); }}><Text style={st.btnBackText}>Back</Text></TouchableOpacity>
              <TouchableOpacity style={st.btnSubmit} onPress={submitQuery}><Text style={st.btnSubmitText}>Ask</Text></TouchableOpacity>
            </View>
            {queryLoading && <Text style={[st.emptyText, { marginTop: 20 }]}>{queryEffort === "high" ? "Thinking hard, this can take 10-30 seconds..." : "Thinking..."}</Text>}
            {!queryLoading && queryAnswer !== "" && (
              <View style={[st.summaryBox, { marginTop: 20 }]}><Markdown text={queryAnswer} style={st.summaryText} colors={C} /></View>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    );
  }

  // --- HISTORY ---
  if (screen === "history") {
    return (
      <SafeAreaView style={st.container}>
        <TouchableOpacity onPress={function () { setScreen("idle"); }} onLongPress={function () { setFeedbackPrevScreen(screen); setFeedbackType("feature"); setFeedbackText(""); setFeedbackImage(null); setScreen("feedback"); }}><Text style={st.title}>HuXa</Text></TouchableOpacity>
        <Text style={st.label}>History</Text>
        <View style={st.datePickerRow}>
          <TouchableOpacity onPress={function () { var d = shiftDate(new Date(historyDate + "T12:00:00"), -1).toISOString().slice(0, 10); setHistoryDate(d); doFetchHistory(historyTab, d); }}><Text style={st.dateArrowLeft}>{"\u25C0"}</Text></TouchableOpacity>
          {Platform.OS === "web" ? <WebDateInput colors={C} value={new Date(historyDate + "T12:00:00")} mode="date" onChange={function (e, date) { if (date) { var d = date.toISOString().slice(0, 10); setHistoryDate(d); doFetchHistory(historyTab, d); } }} /> : <DateTimePicker value={new Date(historyDate + "T12:00:00")} mode="date" display="compact" themeVariant="dark" onChange={function (e, date) { if (date) { var d = date.toISOString().slice(0, 10); setHistoryDate(d); doFetchHistory(historyTab, d); } }} />}
          <TouchableOpacity onPress={function () { var d = shiftDate(new Date(historyDate + "T12:00:00"), 1).toISOString().slice(0, 10); setHistoryDate(d); doFetchHistory(historyTab, d); }}><Text style={st.dateArrowRight}>{"\u25B6"}</Text></TouchableOpacity>
        </View>
        <View style={st.historyTabs}>
          <TouchableOpacity style={[st.historyTab, historyTab === "events" && st.historyTabActive]} onPress={function () { setHistoryTab("events"); doFetchHistory("events", historyDate); }}><Text style={[st.historyTabText, historyTab === "events" && st.historyTabTextActive]}>Events</Text></TouchableOpacity>
          <TouchableOpacity style={[st.historyTab, historyTab === "diary" && st.historyTabActive]} onPress={function () { setHistoryTab("diary"); doFetchHistory("diary", historyDate); }}><Text style={[st.historyTabText, historyTab === "diary" && st.historyTabTextActive]}>Diary</Text></TouchableOpacity>
        </View>
        <ScrollView style={st.historyScroll} contentContainerStyle={st.historyScrollContent}>
          {historyLoading ? <Text style={st.emptyText}>Loading...</Text> : historyTab === "events" ? (
            historyEvents.length === 0 ? <Text style={st.emptyText}>No events found.</Text> :
            historyEvents.map(function (ev) {
              return (
                <View key={ev.id} style={st.eventCard}>
                  <View style={st.eventHeader}>
                    <View style={st.badge}><Text style={st.badgeText}>{ev.type}</Text></View>
                    <Text style={st.eventTime}>{formatTime(ev.client_timestamp)}</Text>
                  </View>
                  {ev.text !== "" && <Text style={st.eventText}>{ev.text}</Text>}
                  {ev.metrics && Object.keys(ev.metrics).length > 0 && (
                    <View style={{ marginTop: 2 }}>
                      {Object.keys(ev.metrics).map(function (k) {
                        var v = ev.metrics[k];
                        var evCat = categories.find(function (c) { return c.key === ev.type; });
                        var fld = evCat && (evCat.fields || []).find(function (fl) { return fl.key === k; });
                        var disp = v === true ? "Yes" : v === false ? "No" : fld && fld.type === "duration" && typeof v === "number" ? formatDuration(v) : String(v);
                        return <Text key={k} style={st.metricLine}>{(fld ? fld.label : k) + ": " + disp}</Text>;
                      })}
                    </View>
                  )}
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <TouchableOpacity style={st.editBtn} onPress={function () { editEvent(ev); }}><Text style={st.editBtnText}>Edit</Text></TouchableOpacity>
                    <TouchableOpacity style={[st.editBtn, { borderColor: C.error }]} onPress={function () { deleteEvent(ev); }}><Text style={[st.editBtnText, { color: C.error }]}>Delete</Text></TouchableOpacity>
                  </View>
                </View>
              );
            })
          ) : historyDiary === null ? <Text style={st.emptyText}>No diary entry for this date.</Text> : (
            <View>
              {SCALE_QUESTIONS.concat(TEXT_QUESTIONS).map(function (q) {
                var ans = historyDiary.answers ? historyDiary.answers[q.key] : undefined;
                if (ans === undefined || ans === "") return null;
                return <View key={q.key} style={st.reviewItem}><Text style={st.reviewLabel}>{q.label}</Text><Text style={st.reviewValue}>{ans}</Text></View>;
              })}
              <View style={{ flexDirection: "row", gap: 8 }}>
                <TouchableOpacity style={st.editBtn} onPress={function () { setDiaryDate(historyDate); setDiaryAnswers(historyDiary.answers || {}); setDiaryStep(0); setScreen("diary-step"); }}><Text style={st.editBtnText}>Edit Diary</Text></TouchableOpacity>
                <TouchableOpacity style={[st.editBtn, { borderColor: C.error }]} onPress={function () { deleteDiary(historyDate); }}><Text style={[st.editBtnText, { color: C.error }]}>Delete Diary</Text></TouchableOpacity>
              </View>
            </View>
          )}
        </ScrollView>
        <View style={st.halfRow}><TouchableOpacity style={st.btnBack} onPress={function () { setScreen("idle"); }}><Text style={st.btnBackText}>Back</Text></TouchableOpacity></View>
        {renderToast()}
        {renderConfirm()}
      </SafeAreaView>
    );
  }

  // --- DIARY LOADING ---
  if (screen === "diary-loading") {
    return <SafeAreaView style={st.container}><Text style={st.label}>Loading...</Text></SafeAreaView>;
  }

  // --- DIARY SUMMARY ---
  if (screen === "diary-summary") {
    return (
      <SafeAreaView style={st.container}>
        <ScrollView style={st.scroll} contentContainerStyle={[st.scrollContent, st.scrollInset]}>
          <TouchableOpacity onPress={function () { setScreen("idle"); }} onLongPress={function () { setFeedbackPrevScreen(screen); setFeedbackType("feature"); setFeedbackText(""); setFeedbackImage(null); setScreen("feedback"); }}><Text style={st.title}>HuXa</Text></TouchableOpacity>
          <Text style={st.label}>Diary</Text>
          <View style={st.datePickerRow}>
            <TouchableOpacity onPress={function () { var d = shiftDate(new Date(diaryDate + "T12:00:00"), -1).toISOString().slice(0, 10); startDiary(d); }}><Text style={st.dateArrowLeft}>{"\u25C0"}</Text></TouchableOpacity>
            {Platform.OS === "web" ? <WebDateInput colors={C} value={new Date(diaryDate + "T12:00:00")} mode="date" onChange={function (e, date) { if (date) { startDiary(date.toISOString().slice(0, 10)); } }} /> : <DateTimePicker value={new Date(diaryDate + "T12:00:00")} mode="date" display="compact" themeVariant="dark" onChange={function (e, date) { if (date) { startDiary(date.toISOString().slice(0, 10)); } }} />}
            <TouchableOpacity onPress={function () { var d = shiftDate(new Date(diaryDate + "T12:00:00"), 1).toISOString().slice(0, 10); startDiary(d); }}><Text style={st.dateArrowRight}>{"\u25B6"}</Text></TouchableOpacity>
          </View>
          <View style={st.summaryBox}><Text style={st.summaryText}>{diarySummary}</Text></View>
          {diaryHasExisting && SCALE_QUESTIONS.concat(TEXT_QUESTIONS).map(function (q) {
            var ans = diaryAnswers[q.key];
            if (ans === undefined || ans === "") return null;
            var display = typeof ans === "object" ? String(ans) : String(ans);
            return <View key={q.key} style={st.reviewItem}><Text style={st.reviewLabel}>{q.label}</Text><Text style={st.reviewValue}>{display}</Text></View>;
          })}
          {diaryHasExisting ? (
            <View style={st.row}>
              <TouchableOpacity style={st.btnBack} onPress={function () { setScreen("idle"); }}><Text style={st.btnBackText}>Looks Good</Text></TouchableOpacity>
              <TouchableOpacity style={st.btnSubmit} onPress={function () { setDiaryStep(0); setScreen("diary-step"); }}><Text style={st.btnSubmitText}>Edit</Text></TouchableOpacity>
            </View>
          ) : (
            <View style={st.row}>
              <TouchableOpacity style={st.btnBack} onPress={function () {
                NetInfo.fetch().then(function (state) {
                  if (state.isConnected) { setScreen("diary-bulk-scales"); }
                  else { showToastMsg("Quick Entry needs internet for AI parsing", "error"); }
                });
              }}><Text style={st.btnBackText}>Quick Entry</Text></TouchableOpacity>
              <TouchableOpacity style={st.btnSubmit} onPress={function () { setDiaryStep(0); setScreen("diary-step"); }}><Text style={st.btnSubmitText}>Continue</Text></TouchableOpacity>
            </View>
          )}
        </ScrollView>
        {renderToast()}
        {renderConfirm()}
      </SafeAreaView>
    );
  }

  // --- DIARY BULK SCALES ---
  if (screen === "diary-bulk-scales") {
    return (
      <SafeAreaView style={st.container}>
        <ScrollView style={st.scroll} contentContainerStyle={[st.scrollContent, st.scrollInset]} keyboardShouldPersistTaps="handled">
          <TouchableOpacity onPress={function () { setScreen("idle"); }} onLongPress={function () { setFeedbackPrevScreen(screen); setFeedbackType("feature"); setFeedbackText(""); setFeedbackImage(null); setScreen("feedback"); }}><Text style={st.title}>HuXa</Text></TouchableOpacity>
          <Text style={st.label}>Rate Your Day</Text>
          {SCALE_QUESTIONS.map(function (q) {
            var current = diaryAnswers[q.key];
            return (
              <View key={q.key} style={{ width: "100%", marginBottom: 16 }}>
                <Text style={st.labelSmall}>{q.label}</Text>
                <View style={st.scaleGrid}>
                  {(function () {
                    var vals = Array.from({ length: q.max - q.min + 1 }, function (_, i) { return i + q.min; });
                    var rows = [];
                    for (var r = 0; r < vals.length; r += 5) {
                      rows.push(<View key={r} style={st.scaleRow}>{vals.slice(r, r + 5).map(function (val) {
                        return (
                          <TouchableOpacity key={val} style={[st.scaleBtn, current === val && st.scaleBtnSelected]} onPress={function () { setDiaryAnswer(q.key, val); }}>
                            <Text style={[st.scaleBtnText, current === val && st.scaleBtnTextSelected]}>{val}</Text>
                          </TouchableOpacity>
                        );
                      })}</View>);
                    }
                    return rows;
                  })()}
                </View>
              </View>
            );
          })}
          <View style={st.row}>
            <TouchableOpacity style={st.btnBack} onPress={function () { setScreen("diary-summary"); }}><Text style={st.btnBackText}>Back</Text></TouchableOpacity>
            <TouchableOpacity style={st.btnSubmit} onPress={function () {
              // Pre-fill bulk text from existing text answers
              var existing = TEXT_QUESTIONS.filter(function (q) { return diaryAnswers[q.key]; })
                .map(function (q) { return q.label + ": " + diaryAnswers[q.key]; }).join("\n");
              setBulkText(existing);
              setScreen("diary-bulk-text");
            }}><Text style={st.btnSubmitText}>Next</Text></TouchableOpacity>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  // --- DIARY BULK TEXT ---
  if (screen === "diary-bulk-text") {
    return (
      <SafeAreaView style={st.container}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, width: "100%" }}>
          <ScrollView style={st.scroll} contentContainerStyle={[st.scrollContent, st.scrollGutter]} keyboardShouldPersistTaps="handled">
            <TouchableOpacity onPress={function () { setScreen("idle"); }} onLongPress={function () { setFeedbackPrevScreen(screen); setFeedbackType("feature"); setFeedbackText(""); setFeedbackImage(null); setScreen("feedback"); }}><Text style={st.title}>HuXa</Text></TouchableOpacity>
            <Text style={st.label}>Describe Your Day</Text>
            <View style={{ width: "100%", alignItems: "flex-start" }}>
              <Text style={{ color: C.muted, fontSize: 13, marginBottom: 8 }}>Answer any or all of these in one go:</Text>
              {TEXT_QUESTIONS.map(function (q) {
                return <Text key={q.key} style={{ color: C.text, fontSize: 13, marginBottom: 2 }}>{"\u2022 " + q.label + " \u2014 " + q.question}</Text>;
              })}
            </View>
            <View style={{ height: 12 }} />
            {renderDictateInput({ style: [st.input, st.textArea, { minHeight: 120 }], placeholder: "Type or dictate your answers...", placeholderTextColor: C.muted, value: bulkText, onChangeText: setBulkText, multiline: true, numberOfLines: 6 },
              function (t) { setBulkText(function (prev) { return appendText(prev, t); }); })}
            <View style={st.row}>
              <TouchableOpacity style={st.btnBack} onPress={function () { setScreen("diary-bulk-scales"); }}><Text style={st.btnBackText}>Back</Text></TouchableOpacity>
              <TouchableOpacity style={st.btnSubmit} onPress={function () {
                var rawText = withLiveText(bulkText);
                if (rawText !== bulkText) setBulkText(rawText);
                if (!rawText.trim()) {
                  // No text, go straight to review
                  setScreen("diary-review");
                  return;
                }
                // Parse text via API
                setScreen("submitting");
                var questions = TEXT_QUESTIONS.map(function (q) { return { key: q.key, label: q.label }; });
                fetch(API_BASE + "/diary/parse-text", {
                  method: "POST",
                  headers: authHeaders(),
                  body: JSON.stringify({ raw_text: rawText, questions: questions }),
                }).then(function (res) {
                  if (!res.ok) return res.json().catch(function () { return {}; }).then(function (b) { throw new Error(b.detail || "HTTP " + res.status); });
                  return res.json();
                }).then(function (data) {
                  var updated = Object.assign({}, diaryAnswers);
                  Object.keys(data.answers).forEach(function (k) {
                    if (data.answers[k]) updated[k] = data.answers[k];
                  });
                  setDiaryAnswers(updated);
                  setScreen("diary-review");
                }).catch(function (err) {
                  showToastMsg(err.message || "Network error", "error");
                  setScreen("diary-bulk-text");
                });
              }}><Text style={st.btnSubmitText}>Review</Text></TouchableOpacity>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    );
  }

  // --- DIARY STEP ---
  if (screen === "diary-step") {
    var q = DIARY_STEPS[diaryStep];
    var isLast = diaryStep === DIARY_STEPS.length - 1;
    var keepLiveAnswer = function () {
      var prev = diaryAnswers[q.key] || "";
      var full = withLiveText(prev);
      if (full !== prev) setDiaryAnswer(q.key, full);
    };
    return (
      <SafeAreaView style={st.container}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, width: "100%" }}>
          <ScrollView style={st.scroll} contentContainerStyle={[st.scrollContent, st.scrollGutter]} keyboardShouldPersistTaps="handled">
            <TouchableOpacity onPress={function () { setScreen("idle"); }} onLongPress={function () { setFeedbackPrevScreen(screen); setFeedbackType("feature"); setFeedbackText(""); setFeedbackImage(null); setScreen("feedback"); }}><Text style={st.title}>HuXa</Text></TouchableOpacity>
            <Text style={st.progressText}>{diaryStep + 1} / {DIARY_STEPS.length}</Text>
            <Text style={st.label}>{q.label}</Text>
            <Text style={st.question}>{q.question}</Text>
            {q.type === "scale" ? renderScaleGrid(q.key, q.min, q.max, function () { if (isLast) setScreen("diary-review"); else setDiaryStep(diaryStep + 1); }) :
              renderDictateInput({ style: [st.input, st.textArea], placeholder: "Type your answer...", placeholderTextColor: C.muted, value: diaryAnswers[q.key] || "", onChangeText: function (t) { setDiaryAnswer(q.key, t); }, multiline: true, numberOfLines: 3 },
                function (t) { setDiaryAnswer(q.key, appendText(diaryAnswers[q.key] || "", t)); })
            }
            <View style={st.row}>
              <TouchableOpacity style={st.btnBack} onPress={function () { keepLiveAnswer(); if (diaryStep > 0) setDiaryStep(diaryStep - 1); else setScreen("diary-summary"); }}><Text style={st.btnBackText}>{diaryStep === 0 ? "Back" : "Prev"}</Text></TouchableOpacity>
              <TouchableOpacity style={st.btnSubmit} onPress={function () { keepLiveAnswer(); if (isLast) setScreen("diary-review"); else setDiaryStep(diaryStep + 1); }}><Text style={st.btnSubmitText}>{isLast ? "Review" : "Next"}</Text></TouchableOpacity>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    );
  }

  // --- DIARY REVIEW ---
  if (screen === "diary-review") {
    return (
      <SafeAreaView style={st.container}>
        <ScrollView style={st.scroll} contentContainerStyle={[st.scrollContent, st.scrollInset]}>
          <TouchableOpacity onPress={function () { setScreen("idle"); }} onLongPress={function () { setFeedbackPrevScreen(screen); setFeedbackType("feature"); setFeedbackText(""); setFeedbackImage(null); setScreen("feedback"); }}><Text style={st.title}>HuXa</Text></TouchableOpacity>
          <Text style={st.label}>Review Your Diary</Text>
          {SCALE_QUESTIONS.concat(TEXT_QUESTIONS).map(function (q) {
            var val = diaryAnswers[q.key];
            return <View key={q.key} style={st.reviewItem}><Text style={st.reviewLabel}>{q.label}</Text><Text style={st.reviewValue}>{val !== undefined && val !== "" ? val : "\u2014"}</Text></View>;
          })}
          <View style={st.row}>
            <TouchableOpacity style={st.btnBack} onPress={function () { setDiaryStep(DIARY_STEPS.length - 1); setScreen("diary-step"); }}><Text style={st.btnBackText}>Edit</Text></TouchableOpacity>
            <TouchableOpacity style={st.btnSubmit} onPress={saveDiary}><Text style={st.btnSubmitText}>Save</Text></TouchableOpacity>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  // --- FEEDBACK ---
  if (screen === "feedback") {
    var pickImage = function () {
      ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        quality: 0.8,
      }).then(function (result) {
        if (!result.canceled && result.assets && result.assets.length > 0) {
          setFeedbackImage(result.assets[0]);
        }
      });
    };

    var uploadAttachment = function (reportId, imageAsset) {
      var formData = new FormData();
      var uri = imageAsset.uri;
      var filename = uri.split("/").pop() || "photo.jpg";
      var match = /\.(\w+)$/.exec(filename);
      var mimeType = imageAsset.mimeType || (match ? "image/" + match[1].replace("jpg", "jpeg") : "image/jpeg");
      if (Platform.OS === "web") {
        return fetch(uri)
          .then(function (r) { return r.blob(); })
          .then(function (blob) {
            formData.append("file", blob, filename);
            return fetch(API_BASE + "/reports/" + reportId + "/attachment", {
              method: "POST",
              headers: bearerHeader(),
              body: formData,
            });
          });
      }
      formData.append("file", { uri: uri, name: filename, type: mimeType });
      return fetch(API_BASE + "/reports/" + reportId + "/attachment", {
        method: "POST",
        headers: bearerHeader(),
        body: formData,
      });
    };

    return (
      <SafeAreaView style={st.container}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, width: "100%" }}>
          <ScrollView style={st.scroll} contentContainerStyle={[st.scrollContent, st.scrollGutter]} keyboardShouldPersistTaps="handled">
            <TouchableOpacity onPress={function () { setScreen(feedbackPrevScreen || "idle"); }}><Text style={st.title}>HuXa</Text></TouchableOpacity>
            <Text style={st.label}>Feedback</Text>
            <View style={st.row}>
              <TouchableOpacity style={[st.btnSubmit, feedbackType === "feature" ? {} : { backgroundColor: C.surface }]} onPress={function () { setFeedbackType("feature"); }}><Text style={st.btnSubmitText}>Feature</Text></TouchableOpacity>
              <TouchableOpacity style={[st.btnSubmit, feedbackType === "bug" ? { backgroundColor: C.error } : { backgroundColor: C.surface }]} onPress={function () { setFeedbackType("bug"); }}><Text style={st.btnSubmitText}>Bug</Text></TouchableOpacity>
            </View>
            <View style={{ height: 12 }} />
            <GrowInput
              style={[st.input, st.textArea, { minHeight: 100 }]}
              placeholder={feedbackType === "bug" ? "Describe the bug..." : "Describe the feature..."}
              placeholderTextColor={C.muted}
              value={feedbackText}
              onChangeText={setFeedbackText}
              multiline
              numberOfLines={4}
              autoFocus
            />
            <TouchableOpacity style={[st.btnBack, { marginTop: 8, alignSelf: "flex-start" }]} onPress={pickImage}>
              <Text style={st.btnBackText}>{feedbackImage ? "Change Image" : "Attach Image"}</Text>
            </TouchableOpacity>
            {feedbackImage && (
              <View style={{ marginTop: 8, alignItems: "center" }}>
                <Image source={{ uri: feedbackImage.uri }} style={{ width: 200, height: 150, borderRadius: C.radius }} resizeMode="cover" />
                <TouchableOpacity style={{ marginTop: 4 }} onPress={function () { setFeedbackImage(null); }}>
                  <Text style={{ color: C.error, fontSize: 12 }}>Remove</Text>
                </TouchableOpacity>
              </View>
            )}
            <View style={[st.row, { marginTop: 12 }]}>
              <TouchableOpacity style={st.btnBack} onPress={function () { setScreen(feedbackPrevScreen || "idle"); setFeedbackImage(null); }}><Text style={st.btnBackText}>Cancel</Text></TouchableOpacity>
              <TouchableOpacity style={st.btnSubmit} onPress={function () {
                if (needsToken()) { showToastMsg("Set your token in Settings first", "error"); return; }
                if (!feedbackText.trim()) { showToastMsg("Please describe your feedback", "error"); return; }
                setScreen("submitting");
                fetch(API_BASE + "/reports", {
                  method: "POST",
                  headers: authHeaders(),
                  body: JSON.stringify({ type: feedbackType, text: feedbackText.trim() }),
                }).then(function (res) {
                  if (res.status === 401 || res.status === 403) throw new Error("Invalid token — check Settings");
                  if (!res.ok) throw new Error("HTTP " + res.status);
                  return res.json();
                }).then(function (report) {
                  if (!feedbackImage) return true;
                  return uploadAttachment(report.id, feedbackImage).then(function (res) { return res.ok; }, function () { return false; });
                }).then(function (imageOk) {
                  if (imageOk) showToastMsg("Feedback sent", "success");
                  else showToastMsg("Feedback sent but image upload failed", "error");
                  setFeedbackText("");
                  setFeedbackImage(null);
                  setScreen("feedback");
                }).catch(function (err) {
                  setScreen("feedback");
                  if (err instanceof TypeError) { addToQueueFn("feedback", { type: feedbackType, text: feedbackText.trim() }); showToastMsg("Feedback saved offline (image not queued)", "success"); setFeedbackText(""); setFeedbackImage(null); return; }
                  showToastMsg(err.message || "Error", "error");
                });
              }}><Text style={st.btnSubmitText}>Send</Text></TouchableOpacity>
            </View>
            <TouchableOpacity style={{ marginTop: 20 }} onPress={function () {
              if (feedbackShowList) { setFeedbackShowList(false); return; }
              if (needsToken()) { showToastMsg("Set your token in Settings first", "error"); return; }
              loadFeedbackList().catch(function (err) { showToastMsg(err.message || "Load failed", "error"); });
            }}><Text style={{ color: C.muted, fontSize: 13 }}>{feedbackShowList ? "Hide History" : "View All Feedback"}</Text></TouchableOpacity>
            {feedbackShowList && feedbackList.map(function (fb) {
              return <View key={fb.id} style={[st.reviewItem, { marginTop: 8 }]}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", width: "100%" }}>
                  <Text style={{ color: fb.type === "bug" ? C.error : C.accent, fontSize: 12, textTransform: "uppercase" }}>{fb.type}</Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={{ color: C.muted, fontSize: 12 }}>{fb.created_at.slice(0, 10)}</Text>
                    <TouchableOpacity onPress={function () {
                      fetch(API_BASE + "/reports/" + fb.id, { method: "DELETE", headers: authHeaders() })
                        .then(function (res) { if (!res.ok) throw new Error("HTTP " + res.status); setFeedbackList(feedbackList.filter(function (f) { return f.id !== fb.id; })); showToastMsg("Deleted", "success"); })
                        .catch(function (err) { showToastMsg(err.message, "error"); });
                    }}><Text style={{ color: C.error, fontSize: 12 }}>Delete</Text></TouchableOpacity>
                  </View>
                </View>
                <Text style={{ color: C.text, fontSize: 14, marginTop: 4 }}>{fb.text}</Text>
                {fb.attachment && (
                  <FeedbackImage uri={API_BASE + "/attachments/" + fb.attachment} radius={C.radius} />
                )}
              </View>;
            })}
          </ScrollView>
        </KeyboardAvoidingView>
        {renderToast()}
        {renderConfirm()}
      </SafeAreaView>
    );
  }

  // --- TETRIS (hidden, no token needed) ---
  if (screen === "tetris") {
    return (
      <SafeAreaView style={st.container}>
        <StatusBar barStyle={C.statusBar} />
        <Tetris colors={C} styles={st} onExit={function () { setScreen("idle"); }} />
      </SafeAreaView>
    );
  }

  return <SafeAreaView style={st.container}><Text style={st.label}>Unknown screen</Text><TouchableOpacity style={st.btnBack} onPress={function () { setScreen("idle"); }}><Text style={st.btnBackText}>Home</Text></TouchableOpacity></SafeAreaView>;
}

