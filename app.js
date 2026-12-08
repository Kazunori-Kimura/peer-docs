const STUN_CONFIG = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
};

const CHUNK_SIZE = 16384;
const HIGH_WATER_MARK = 131072;
const LOW_WATER_MARK = 65536;
const DANGEROUS_EXTENSIONS = new Set([".exe", ".bat", ".cmd", ".sh", ".scr", ".vbs", ".js"]);

const statusBadge = document.getElementById("statusBadge");
const modeLabel = document.getElementById("modeLabel");
const startHostBtn = document.getElementById("startHostBtn");
const startGuestBtn = document.getElementById("startGuestBtn");
const outgoingCode = document.getElementById("outgoingCode");
const incomingCode = document.getElementById("incomingCode");
const copyCodeBtn = document.getElementById("copyCodeBtn");
const copyFeedback = document.getElementById("copyFeedback");
const qrContainer = document.getElementById("qrContainer");
const applyCodeBtn = document.getElementById("applyCodeBtn");
const scanQrBtn = document.getElementById("scanQrBtn");
const stopScanBtn = document.getElementById("stopScanBtn");
const scannerArea = document.getElementById("scannerArea");
const qrVideo = document.getElementById("qrVideo");
const qrCanvas = document.getElementById("qrCanvas");
const notificationArea = document.getElementById("notificationArea");
const dropZone = document.getElementById("dropZone");
const fileInput = document.getElementById("fileInput");
const sendFileBtn = document.getElementById("sendFileBtn");
const selectedFileInfo = document.getElementById("selectedFileInfo");
const sendProgress = document.getElementById("sendProgress");
const sendProgressText = document.getElementById("sendProgressText");
const receiveProgress = document.getElementById("receiveProgress");
const receiveProgressText = document.getElementById("receiveProgressText");
const receivedFilePanel = document.getElementById("receivedFilePanel");
const receivedName = document.getElementById("receivedName");
const receivedSize = document.getElementById("receivedSize");
const receivedExt = document.getElementById("receivedExt");
const dangerWarning = document.getElementById("dangerWarning");
const saveFileBtn = document.getElementById("saveFileBtn");

let mode = null;
let peerConnection = null;
let dataChannel = null;
let selectedFile = null;
let receivedFile = null;
let receivedMeta = null;
let receiveChunks = [];
let receivedBytes = 0;

let qrStream = null;
let qrAnimationId = null;

function notify(type, message) {
  const note = document.createElement("div");
  note.className = `note ${type}`;
  note.textContent = message;
  notificationArea.prepend(note);
  while (notificationArea.children.length > 4) {
    notificationArea.removeChild(notificationArea.lastChild);
  }
}

function setStatus(state, label) {
  statusBadge.textContent = label;
  statusBadge.className = `badge ${state}`;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getExtension(fileName) {
  const lastDot = fileName.lastIndexOf(".");
  if (lastDot < 0) return "(なし)";
  return fileName.slice(lastDot).toLowerCase();
}

function isDangerousExtension(fileName) {
  return DANGEROUS_EXTENSIONS.has(getExtension(fileName));
}

function resetTransferUi() {
  sendProgress.value = 0;
  sendProgressText.textContent = "0%";
  receiveProgress.value = 0;
  receiveProgressText.textContent = "0%";
  receivedFilePanel.classList.add("hidden");
  dangerWarning.classList.add("hidden");
  dangerWarning.textContent = "";
  receivedFile = null;
  receivedMeta = null;
  receiveChunks = [];
  receivedBytes = 0;
}

function clearQr() {
  qrContainer.textContent = "";
}

function renderQr(text) {
  clearQr();
  if (!text) return;
  new QRCode(qrContainer, {
    text,
    width: 170,
    height: 170,
    colorDark: "#000000",
    colorLight: "#ffffff",
    correctLevel: QRCode.CorrectLevel.M,
  });
}

async function collectReadableStream(readable) {
  const chunks = [];
  const reader = readable.getReader();
  
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(new Uint8Array(value));
      }
    }
  } catch (error) {
    throw error;
  } finally {
    reader.releaseLock();
  }
  
  // Merge chunks
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.length;
  }
  
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  
  return merged;
}

function bytesToBase64(bytes) {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function base64ToBytes(base64Text) {
  const binary = atob(base64Text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function compressForShare(text) {
  const input = new TextEncoder().encode(text);
  if (typeof CompressionStream === "undefined") {
    return `U1:${bytesToBase64(input)}`;
  }

  // Create a timeout promise
  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(() => reject(new Error("Compression timeout")), 3000);
  });

  try {
    const cs = new CompressionStream("deflate-raw");
    
    const compressionPromise = (async () => {
      const writer = cs.writable.getWriter();
      try {
        await writer.write(input);
        await writer.close();
      } finally {
        try {
          writer.releaseLock();
        } catch (e) {
          // Already released
        }
      }
      
      const compressed = await collectReadableStream(cs.readable);
      return `C1:${bytesToBase64(compressed)}`;
    })();
    
    return await Promise.race([compressionPromise, timeoutPromise]);
  } catch (error) {
    return `U1:${bytesToBase64(input)}`;
  }
}

async function decompressSharedCode(text) {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error("空のコードです。");
  }

  const [prefix, payload] = trimmed.includes(":")
    ? [trimmed.slice(0, 3), trimmed.slice(3)]
    : ["C1:", trimmed];

  const bytes = base64ToBytes(payload);

  if (prefix === "U1:") {
    return new TextDecoder().decode(bytes);
  }

  if (prefix !== "C1:") {
    throw new Error("未対応のコード形式です。");
  }

  if (typeof DecompressionStream === "undefined") {
    throw new Error("このブラウザは圧縮コード復元に未対応です。別ブラウザをご利用ください。");
  }

  try {
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    await writer.write(bytes);
    await writer.close();
    const decompressed = await collectReadableStream(ds.readable);
    return new TextDecoder().decode(decompressed);
  } catch (error) {
    throw new Error(`コード復元エラー: ${error.message}`);
  }
}

async function encodeDescription(description) {
  const payload = JSON.stringify({ type: description.type, sdp: description.sdp });
  return compressForShare(payload);
}

async function decodeDescription(code) {
  const payload = await decompressSharedCode(code);
  const parsed = JSON.parse(payload);
  if (!parsed || typeof parsed.type !== "string" || typeof parsed.sdp !== "string") {
    throw new Error("SDPデータ形式が不正です。");
  }
  return parsed;
}

function waitForIceComplete(pc) {
  if (pc.iceGatheringState === "complete") {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      pc.removeEventListener("icegatheringstatechange", onChange);
      resolve();
    }, 10000);

    const onChange = () => {
      if (pc.iceGatheringState === "complete") {
        clearTimeout(timeout);
        pc.removeEventListener("icegatheringstatechange", onChange);
        resolve();
      }
    };

    pc.addEventListener("icegatheringstatechange", onChange);
  });
}

function setupPeerConnection() {
  if (peerConnection) {
    peerConnection.close();
  }

  peerConnection = new RTCPeerConnection(STUN_CONFIG);
  peerConnection.addEventListener("connectionstatechange", () => {
    const state = peerConnection.connectionState;
    if (state === "connected") {
      setStatus("connected", "接続完了");
      notify("success", "P2P接続が確立されました。");
      sendFileBtn.disabled = !selectedFile || !isDataChannelReady();
    } else if (state === "connecting") {
      setStatus("waiting", "接続中");
    } else if (state === "failed") {
      setStatus("disconnected", "接続失敗");
      notify("error", "接続に失敗しました。コード交換をやり直してください。");
    } else if (state === "disconnected") {
      setStatus("disconnected", "切断");
    } else if (state === "closed") {
      setStatus("closed", "切断");
    }
  });

  peerConnection.addEventListener("datachannel", (event) => {
    dataChannel = event.channel;
    setupDataChannelHandlers();
  });
}

function isDataChannelReady() {
  return dataChannel && dataChannel.readyState === "open";
}

function setupDataChannelHandlers() {
  if (!dataChannel) return;

  dataChannel.binaryType = "arraybuffer";
  dataChannel.bufferedAmountLowThreshold = LOW_WATER_MARK;

  dataChannel.onopen = () => {
    notify("success", "データチャネルが利用可能です。");
    sendFileBtn.disabled = !selectedFile;
  };

  dataChannel.onclose = () => {
    sendFileBtn.disabled = true;
    notify("info", "データチャネルが閉じられました。");
  };

  dataChannel.onerror = () => {
    notify("error", "データチャネルでエラーが発生しました。");
  };

  dataChannel.onmessage = async (event) => {
    if (typeof event.data === "string") {
      handleStringMessage(event.data);
      return;
    }

    const bytes = new Uint8Array(event.data);
    receiveChunks.push(bytes);
    receivedBytes += bytes.byteLength;

    if (receivedMeta && receivedMeta.size > 0) {
      const percent = Math.min(100, Math.floor((receivedBytes / receivedMeta.size) * 100));
      receiveProgress.value = percent;
      receiveProgressText.textContent = `${percent}%`;
    }
  };
}

function handleStringMessage(text) {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    notify("error", "受信メッセージの解析に失敗しました。");
    return;
  }

  if (message.kind === "meta") {
    if (!message.name || typeof message.size !== "number") {
      notify("error", "受信メタデータが不正です。");
      return;
    }
    receivedMeta = {
      name: String(message.name),
      size: Number(message.size),
      type: typeof message.type === "string" ? message.type : "application/octet-stream",
    };
    receiveChunks = [];
    receivedBytes = 0;
    receiveProgress.value = 0;
    receiveProgressText.textContent = "0%";
    receivedFilePanel.classList.add("hidden");
    notify("info", `受信開始: ${receivedMeta.name} (${formatBytes(receivedMeta.size)})`);
    return;
  }

  if (message.kind === "end") {
    if (!receivedMeta) {
      notify("error", "メタデータなしで転送終了通知を受信しました。");
      return;
    }

    const blob = new Blob(receiveChunks, {
      type: receivedMeta.type || "application/octet-stream",
    });

    receivedFile = {
      blob,
      name: receivedMeta.name,
      size: receivedMeta.size,
    };

    renderReceivedFilePanel();
    receiveProgress.value = 100;
    receiveProgressText.textContent = "100%";
    notify("success", `受信完了: ${receivedMeta.name}`);
    return;
  }

  notify("error", "未対応のメッセージ種別を受信しました。");
}

function renderReceivedFilePanel() {
  if (!receivedFile) return;

  const ext = getExtension(receivedFile.name);
  receivedName.textContent = receivedFile.name;
  receivedSize.textContent = formatBytes(receivedFile.size);
  receivedExt.textContent = ext;

  if (isDangerousExtension(receivedFile.name)) {
    dangerWarning.textContent = "警告: 実行可能な拡張子の可能性があります。安全性を確認するまで保存しないでください。";
    dangerWarning.classList.remove("hidden");
  } else {
    dangerWarning.classList.add("hidden");
    dangerWarning.textContent = "";
  }

  receivedFilePanel.classList.remove("hidden");
}

async function startAsHost() {
  try {
    mode = "host";
    modeLabel.textContent = "現在: 送信側（ホスト）";
    applyCodeBtn.textContent = "Answerを適用して接続";
    applyCodeBtn.disabled = false;
    scanQrBtn.disabled = false;
    outgoingCode.value = "";
    incomingCode.value = "";
    clearQr();
    resetTransferUi();

    setupPeerConnection();
    dataChannel = peerConnection.createDataChannel("file-transfer");
    setupDataChannelHandlers();

    setStatus("waiting", "待機中");

    const offer = await peerConnection.createOffer();
    await peerConnection.setLocalDescription(offer);
    await waitForIceComplete(peerConnection);
    const code = await encodeDescription(peerConnection.localDescription);
    outgoingCode.value = code;
    copyCodeBtn.disabled = false;
    renderQr(code);

    notify("info", "Offerを生成しました。相手に共有してください。");
  } catch (error) {
    notify("error", `ホスト開始エラー: ${error.message}`);
    throw error;
  }
}

async function startAsGuest() {
  mode = "guest";
  modeLabel.textContent = "現在: 受信側（ゲスト）";
  applyCodeBtn.textContent = "Offerを読み込んでAnswer作成";
  applyCodeBtn.disabled = false;
  scanQrBtn.disabled = false;
  outgoingCode.value = "";
  incomingCode.value = "";
  clearQr();
  resetTransferUi();

  setupPeerConnection();
  setStatus("waiting", "待機中");
  notify("info", "Offerコードの入力を待機しています。");
}

async function applyCodeFlow(codeText) {
  if (!mode) {
    notify("error", "先にモードを選択してください。");
    return;
  }

  if (!peerConnection) {
    setupPeerConnection();
  }

  let description;
  try {
    description = await decodeDescription(codeText);
  } catch (error) {
    notify("error", `コード解析エラー: ${error.message}`);
    return;
  }

  try {
    if (mode === "guest") {
      if (description.type !== "offer") {
        throw new Error("ゲスト側にはOfferを入力してください。");
      }
      await peerConnection.setRemoteDescription(description);
      const answer = await peerConnection.createAnswer();
      await peerConnection.setLocalDescription(answer);
      await waitForIceComplete(peerConnection);
      const answerCode = await encodeDescription(peerConnection.localDescription);
      outgoingCode.value = answerCode;
      copyCodeBtn.disabled = false;
      renderQr(answerCode);
      notify("success", "Answerを生成しました。ホストへ共有してください。");
      return;
    }

    if (description.type !== "answer") {
      throw new Error("ホスト側にはAnswerを入力してください。");
    }
    await peerConnection.setRemoteDescription(description);
    notify("success", "Answerを適用しました。接続完了を待っています。");
  } catch (error) {
    notify("error", `接続処理エラー: ${error.message}`);
  }
}

async function copyOutgoingCode() {
  if (!outgoingCode.value) return;

  try {
    await navigator.clipboard.writeText(outgoingCode.value);
    copyFeedback.textContent = "コピーしました";
    setTimeout(() => {
      copyFeedback.textContent = "";
    }, 1200);
  } catch {
    copyFeedback.textContent = "コピーに失敗しました";
  }
}

function stopScanWithMessage(message) {
  stopQrScanner();
  if (message) {
    notify("info", message);
  }
}

function stopQrScanner() {
  if (qrAnimationId) {
    cancelAnimationFrame(qrAnimationId);
    qrAnimationId = null;
  }

  if (qrStream) {
    for (const track of qrStream.getTracks()) {
      track.stop();
    }
    qrStream = null;
  }

  qrVideo.srcObject = null;
  scannerArea.classList.add("hidden");
  stopScanBtn.disabled = true;
}

async function startQrScanner() {
  if (!window.isSecureContext) {
    notify("error", "QRスキャンにはHTTPSまたはlocalhostが必要です。");
    return;
  }

  if (typeof jsQR === "undefined") {
    notify("error", "QRスキャンライブラリが読み込まれていません。");
    return;
  }

  stopQrScanner();

  try {
    qrStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } },
      audio: false,
    });

    qrVideo.srcObject = qrStream;
    await qrVideo.play();
    scannerArea.classList.remove("hidden");
    stopScanBtn.disabled = false;

    const ctx = qrCanvas.getContext("2d", { willReadFrequently: true });

    const scanLoop = () => {
      if (!qrStream) return;

      const width = qrVideo.videoWidth;
      const height = qrVideo.videoHeight;

      if (width > 0 && height > 0) {
        qrCanvas.width = width;
        qrCanvas.height = height;
        ctx.drawImage(qrVideo, 0, 0, width, height);
        const imageData = ctx.getImageData(0, 0, width, height);
        const result = jsQR(imageData.data, width, height, {
          inversionAttempts: "dontInvert",
        });

        if (result && result.data) {
          incomingCode.value = result.data;
          stopQrScanner();
          applyCodeFlow(result.data);
          notify("success", "QRコードを読み取りました。");
          return;
        }
      }

      qrAnimationId = requestAnimationFrame(scanLoop);
    };

    qrAnimationId = requestAnimationFrame(scanLoop);
  } catch (error) {
    stopQrScanner();
    notify("error", `カメラ起動に失敗しました: ${error.message}`);
  }
}

function pickFile(file) {
  selectedFile = file || null;
  if (!selectedFile) {
    selectedFileInfo.textContent = "未選択";
    sendFileBtn.disabled = true;
    return;
  }

  selectedFileInfo.textContent = `${selectedFile.name} (${formatBytes(selectedFile.size)})`;
  sendFileBtn.disabled = !isDataChannelReady();
}

function waitForBufferedAmountLow(channel) {
  return new Promise((resolve) => {
    const onLow = () => {
      channel.removeEventListener("bufferedamountlow", onLow);
      resolve();
    };
    channel.addEventListener("bufferedamountlow", onLow);
  });
}

async function sendSelectedFile() {
  if (!selectedFile) {
    notify("error", "先にファイルを選択してください。");
    return;
  }

  if (!isDataChannelReady()) {
    notify("error", "データチャネルが未接続です。");
    return;
  }

  sendFileBtn.disabled = true;

  const metadata = {
    kind: "meta",
    name: selectedFile.name,
    size: selectedFile.size,
    type: selectedFile.type || "application/octet-stream",
  };

  dataChannel.send(JSON.stringify(metadata));

  let offset = 0;
  while (offset < selectedFile.size) {
    const slice = selectedFile.slice(offset, offset + CHUNK_SIZE);
    const chunkBuffer = await slice.arrayBuffer();

    if (dataChannel.bufferedAmount > HIGH_WATER_MARK) {
      await waitForBufferedAmountLow(dataChannel);
    }

    dataChannel.send(chunkBuffer);
    offset += chunkBuffer.byteLength;

    const percent = Math.min(100, Math.floor((offset / selectedFile.size) * 100));
    sendProgress.value = percent;
    sendProgressText.textContent = `${percent}%`;
  }

  dataChannel.send(JSON.stringify({ kind: "end" }));
  sendProgress.value = 100;
  sendProgressText.textContent = "100%";
  notify("success", `送信完了: ${selectedFile.name}`);
  sendFileBtn.disabled = !isDataChannelReady();
}

function saveReceivedFile() {
  if (!receivedFile) {
    notify("error", "保存できる受信ファイルがありません。");
    return;
  }

  const objectUrl = URL.createObjectURL(receivedFile.blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = receivedFile.name;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 1000);
}

function setupFileDnD() {
  dropZone.addEventListener("dragover", (event) => {
    event.preventDefault();
    dropZone.classList.add("dragover");
  });

  dropZone.addEventListener("dragleave", () => {
    dropZone.classList.remove("dragover");
  });

  dropZone.addEventListener("drop", (event) => {
    event.preventDefault();
    dropZone.classList.remove("dragover");

    const [file] = event.dataTransfer.files;
    if (file) {
      pickFile(file);
    }
  });
}

function setupEvents() {
  startHostBtn.addEventListener("click", () => {
    startAsHost().catch((error) => {
      notify("error", `ホスト開始に失敗: ${error.message}`);
    });
  });

  startGuestBtn.addEventListener("click", () => {
    startAsGuest().catch((error) => {
      notify("error", `ゲスト開始に失敗: ${error.message}`);
    });
  });

  applyCodeBtn.addEventListener("click", () => {
    const codeText = incomingCode.value.trim();
    if (!codeText) {
      notify("error", "コード入力欄が空です。");
      return;
    }
    applyCodeFlow(codeText);
  });

  copyCodeBtn.addEventListener("click", copyOutgoingCode);
  scanQrBtn.addEventListener("click", startQrScanner);
  stopScanBtn.addEventListener("click", () => stopScanWithMessage("スキャンを停止しました。"));
  sendFileBtn.addEventListener("click", sendSelectedFile);
  saveFileBtn.addEventListener("click", saveReceivedFile);

  fileInput.addEventListener("change", (event) => {
    const [file] = event.target.files;
    pickFile(file);
  });

  window.addEventListener("beforeunload", () => {
    stopQrScanner();
    if (peerConnection) {
      peerConnection.close();
    }
  });

  setupFileDnD();
}

function init() {
  setStatus("disconnected", "未接続");
  notify("info", "モードを選択して接続を開始してください。");
  setupEvents();
}

init();
