// VoteChain frontend: hash-routed single-page app talking to the Voting contract via ethers.js v6
/* global ethers */

let provider = null; // MetaMask BrowserProvider (after connecting)
let readProvider = null; // provider used for reads (public RPC before connecting)
let signer = null;
let account = null;
let contract = null;
let elections = [];
let chainNow = Math.floor(Date.now() / 1000);
let filter = "all";
let search = "";
let subscribed = false;

const $ = (id) => document.getElementById(id);

// ---------- Helpers ----------
function toast(message, type = "info", timeout = 4000) {
  const box = $("toasts");
  if (type !== "info" || timeout === 0) box.querySelectorAll(".toast.sticky").forEach((t) => t.remove());
  const el = document.createElement("div");
  el.className = `toast ${type}${timeout === 0 ? " sticky" : ""}`;
  el.textContent = message;
  box.appendChild(el);
  if (timeout) setTimeout(() => el.remove(), timeout);
  else if (type === "error") el.addEventListener("click", () => el.remove());
}

function errorMessage(err) {
  if (err?.code === 4001 || err?.code === "ACTION_REJECTED") return "Transaction rejected in MetaMask.";
  const reason = err?.reason || err?.shortMessage || err?.info?.error?.message || err?.message || "Something went wrong";
  const m = String(reason).match(/reverted with reason string '([^']+)'/);
  return m ? m[1] : String(reason).replace(/^execution reverted: ?/, "");
}

const short = (a) => (a ? `${a.slice(0, 6)}...${a.slice(-4)}` : "");
const isMe = (a) => account && a && a.toLowerCase() === account.toLowerCase();
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function fmtDate(ts) {
  return new Date(Number(ts) * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function timeLeft(seconds) {
  seconds = Math.max(0, Number(seconds));
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
}

function avatar(addr) {
  const hue = parseInt(addr.slice(2, 8), 16) % 360;
  const hue2 = (hue + 60) % 360;
  return `<span class="avatar" style="background:linear-gradient(135deg,hsl(${hue} 70% 55%),hsl(${hue2} 70% 45%))"></span>`;
}

// ---------- Wallet connection ----------
async function connectWallet() {
  if (!window.ethereum) {
    toast("MetaMask not detected. Install the MetaMask extension and reload.", "error", 0);
    return;
  }
  if (!window.CONTRACT_ADDRESS) {
    toast("Contract not deployed yet. Run `npm run deploy:local` first.", "error", 0);
    return;
  }
  try {
    await window.ethereum.request({ method: "eth_requestAccounts" });
    await ensureNetwork();
    provider = new ethers.BrowserProvider(window.ethereum);
    readProvider = provider;
    signer = await provider.getSigner();
    account = await signer.getAddress();
    contract = new ethers.Contract(window.CONTRACT_ADDRESS, window.CONTRACT_ABI, signer);
    await renderWallet();
    await refresh();
    subscribeToEvents();
  } catch (err) {
    toast(errorMessage(err), "error");
  }
}

// Ask MetaMask to switch to the chain the contract was deployed on (adds Hardhat Local if missing).
async function ensureNetwork() {
  const wanted = "0x" + Number(window.CHAIN_ID).toString(16);
  const current = await window.ethereum.request({ method: "eth_chainId" });
  if (current === wanted) return;
  try {
    await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: wanted }] });
  } catch (err) {
    if (err.code === 4902 && Number(window.CHAIN_ID) === 31337) {
      await window.ethereum.request({
        method: "wallet_addEthereumChain",
        params: [{
          chainId: wanted,
          chainName: "Hardhat Local",
          rpcUrls: ["http://127.0.0.1:8545"],
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        }],
      });
    } else {
      throw err;
    }
  }
}

async function renderWallet() {
  const box = $("wallet");
  if (!account) {
    box.innerHTML = `<button id="connectBtn" class="btn primary">Connect MetaMask</button>`;
    $("connectBtn").onclick = connectWallet;
    return;
  }
  const net = await provider.getNetwork();
  const ok = Number(net.chainId) === Number(window.CHAIN_ID);
  const name = Number(net.chainId) === 31337 ? "Hardhat Local" : Number(net.chainId) === 11155111 ? "Sepolia" : `Chain ${net.chainId}`;
  const bal = ethers.formatEther(await provider.getBalance(account));
  box.innerHTML = `
    <span class="chip net ${ok ? "" : "wrong"}"><span class="dot"></span>${ok ? name : "Wrong network"}</span>
    <span class="chip">${avatar(account)} ${short(account)} &middot; ${Number(bal).toFixed(3)} ETH</span>`;
}

// read-only access before a wallet is connected, so anyone can watch results
function initReadOnly() {
  if (!window.CONTRACT_ADDRESS || !window.RPC_URL || !window.CONTRACT_ABI?.length) return;
  readProvider = new ethers.JsonRpcProvider(window.RPC_URL);
  contract = new ethers.Contract(window.CONTRACT_ADDRESS, window.CONTRACT_ABI, readProvider);
}

function subscribeToEvents() {
  if (subscribed || !contract) return;
  subscribed = true;
  const update = () => refresh().catch(() => {});
  contract.on("VoteCast", update);
  contract.on("ElectionCreated", update);
  contract.on("VoterRegistered", update);
}

// ---------- Data ----------
async function loadElections() {
  if (!contract) return;
  const list = await contract.getElections();
  chainNow = (await readProvider.getBlock("latest")).timestamp;
  elections = await Promise.all(list.map(async (e, id) => {
    const [candidates, voted, registered] = await Promise.all([
      contract.getCandidates(id),
      account ? contract.hasVoted(id, account) : false,
      account ? contract.isRegistered(id, account) : false,
    ]);
    return { id, ...e.toObject(), candidates: candidates.map((c) => c.toObject()), voted, registered };
  }));
}

function phaseOf(e) {
  if (chainNow < Number(e.startTime)) return { key: "upcoming", label: "Upcoming" };
  if (chainNow < Number(e.endTime)) return { key: "live", label: "Live" };
  return { key: "ended", label: "Ended" };
}

// what the connected wallet can do in this election
function voterStatus(e) {
  const phase = phaseOf(e).key;
  if (!account) return { key: "", label: "", text: "Connect MetaMask to check whether you can vote.", tone: "info" };
  if (e.voted) return { key: "voted", label: "You voted", text: "Your vote has been recorded on the blockchain. It cannot be changed or cast twice.", tone: "ok" };
  if (phase === "upcoming") return { key: "", label: "", text: `Voting opens on ${fmtDate(e.startTime)}.`, tone: "warn" };
  if (phase === "ended") return { key: "", label: "", text: "Voting has closed. The final result is shown on the right.", tone: "info" };
  if (e.restricted && !e.registered) return { key: "no", label: "Not registered", text: "This election is restricted and your wallet is not on the voter list. Ask the organiser to register your address.", tone: "bad" };
  return { key: "eligible", label: "You can vote", text: "You are eligible to vote. Select one candidate and confirm the transaction in MetaMask.", tone: "info" };
}

// leader worked out locally from the same tallies getWinner() uses
function leaderOf(e) {
  let index = 0;
  let votes = 0;
  let tie = false;
  e.candidates.forEach((c, i) => {
    const v = Number(c.votes);
    if (v > votes) { index = i; votes = v; tie = false; } else if (v === votes && i !== index) tie = true;
  });
  return { index, votes, tie };
}

async function refresh() {
  try {
    await loadElections();
  } catch (err) {
    console.error(err);
  }
  render();
}

// ---------- Views ----------
function render() {
  const hash = location.hash || "#/";
  document.querySelectorAll(".nav a").forEach((a) => a.classList.remove("active"));
  const m = hash.match(/^#\/election\/(\d+)/);
  if (m) return renderBallot(Number(m[1]));
  if (hash.startsWith("#/create")) { setActive("create"); return renderCreate(); }
  if (hash.startsWith("#/how")) { setActive("how"); return renderHow(); }
  setActive("home");
  renderHome();
}

function setActive(route) {
  const a = document.querySelector(`.nav a[data-route="${route}"]`);
  if (a) a.classList.add("active");
}

function notDeployed() {
  return `<div class="panel empty">
    <h2>Contract not deployed yet</h2>
    <p>Start a local chain with <code>npm run node</code>, then run <code>npm run deploy:local</code> and reload this page.</p>
  </div>`;
}

function renderHome() {
  const app = $("app");
  if (!window.CONTRACT_ADDRESS) { app.innerHTML = notDeployed(); return; }

  const live = elections.filter((e) => phaseOf(e).key === "live");
  const totalVotes = elections.reduce((s, e) => s + Number(e.totalVotes), 0);
  const voters = elections.reduce((s, e) => s + Number(e.registeredCount), 0);
  const featured = live.sort((a, b) => Number(b.totalVotes) - Number(a.totalVotes))[0] || elections[0];

  let list = elections.filter((e) => {
    const p = phaseOf(e).key;
    if (filter === "mine") return account && (isMe(e.organiser) || e.voted || e.registered);
    return filter === "all" || p === filter;
  });
  if (search) {
    const q = search.toLowerCase();
    list = list.filter((e) => e.title.toLowerCase().includes(q) || e.description.toLowerCase().includes(q));
  }
  list = [...list].reverse();

  app.innerHTML = `
    <section class="hero">
      <div>
        <h1>Tamper-proof elections on Ethereum</h1>
        <p>Every vote is a signed MetaMask transaction. The smart contract enforces one wallet, one vote and the voting window, and anyone can audit the tally.</p>
        ${account ? `<a href="#/create" class="btn">Create an election</a>` : `<button class="btn" id="heroConnect">Connect MetaMask</button>`}
      </div>
      <div class="hero-card">
        ${featured ? `<h3>${phaseOf(featured).label}: ${esc(featured.title)}</h3>${resultBars(featured, 3)}` : `<h3>No elections yet</h3><p>Create the first one.</p>`}
      </div>
    </section>

    <section class="stats">
      <div class="stat"><b>${elections.length}</b><span>Elections</span></div>
      <div class="stat"><b>${live.length}</b><span>Live now</span></div>
      <div class="stat"><b>${totalVotes}</b><span>Votes cast</span></div>
      <div class="stat"><b>${voters}</b><span>Registered voters</span></div>
    </section>

    <div class="toolbar">
      <div class="tabs">
        ${["all", "live", "upcoming", "ended", "mine"].map((f) => `<button data-f="${f}" class="${filter === f ? "active" : ""}">${f === "mine" ? "My elections" : f[0].toUpperCase() + f.slice(1)}</button>`).join("")}
      </div>
      <input id="search" placeholder="Search elections..." value="${esc(search)}" />
    </div>

    <section class="grid">
      ${list.length ? list.map(card).join("") : `<div class="empty card">No elections match this filter.</div>`}
    </section>`;

  const hc = $("heroConnect");
  if (hc) hc.onclick = connectWallet;
  app.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => { filter = b.dataset.f; renderHome(); }));
  const s = $("search");
  s.oninput = () => {
    search = s.value;
    const pos = s.selectionStart;
    renderHome();
    const again = $("search");
    again.focus();
    again.setSelectionRange(pos, pos);
  };
}

function card(e) {
  const phase = phaseOf(e);
  const status = voterStatus(e);
  const lead = leaderOf(e);
  const leaderText = Number(e.totalVotes) === 0 ? "No votes yet" : lead.tie ? "Tied at the top" : `${phase.key === "ended" ? "Winner" : "Leading"}: <b>${esc(e.candidates[lead.index].name)}</b>`;
  const timing = phase.key === "live" ? `${timeLeft(Number(e.endTime) - chainNow)} left` : phase.key === "upcoming" ? `Opens in ${timeLeft(Number(e.startTime) - chainNow)}` : `Closed ${fmtDate(e.endTime)}`;
  return `
    <a class="card" href="#/election/${e.id}">
      <div class="card-head"><h3>${esc(e.title)}</h3><span class="by">#${e.id}</span></div>
      <p class="desc">${esc(e.description) || "&nbsp;"}</p>
      <div class="tags">
        <span class="tag ${phase.key}">${phase.label}</span>
        <span class="tag">${e.restricted ? "Restricted" : "Open"}</span>
        ${status.label ? `<span class="tag ${status.key}">${status.label}</span>` : ""}
        ${isMe(e.organiser) ? `<span class="tag">Organiser</span>` : ""}
      </div>
      <div class="leader">${leaderText}</div>
      <div class="card-foot"><span>${e.candidates.length} candidates &middot; ${e.totalVotes} votes</span><span>${timing}</span></div>
    </a>`;
}

function resultBars(e, limit) {
  const total = Number(e.totalVotes);
  const lead = leaderOf(e);
  let rows = e.candidates.map((c, i) => ({ ...c, i }));
  if (limit) rows = [...rows].sort((a, b) => Number(b.votes) - Number(a.votes)).slice(0, limit);
  return rows.map((c) => {
    const pct = total ? Math.round((Number(c.votes) / total) * 100) : 0;
    const isLead = total > 0 && !lead.tie && c.i === lead.index;
    return `
      <div class="result ${isLead ? "lead" : ""}">
        <div class="result-row"><span>${esc(c.name)}</span><span>${c.votes} (${pct}%)</span></div>
        <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
      </div>`;
  }).join("");
}

function renderBallot(id) {
  const app = $("app");
  if (!window.CONTRACT_ADDRESS) { app.innerHTML = notDeployed(); return; }
  const e = elections.find((x) => x.id === id);
  if (!e) { app.innerHTML = `<div class="panel empty"><h2>Election not found</h2><a class="btn" href="#/">Back to elections</a></div>`; return; }

  const phase = phaseOf(e);
  const status = voterStatus(e);
  const canVote = status.key === "eligible";
  const lead = leaderOf(e);
  const total = Number(e.totalVotes);
  const turnout = e.restricted && Number(e.registeredCount) ? Math.round((total / Number(e.registeredCount)) * 100) + "%" : "Open";

  let winner = "";
  if (phase.key === "ended") {
    winner = total === 0
      ? `<div class="winner tie"><h3>No votes were cast</h3></div>`
      : lead.tie
        ? `<div class="winner tie"><h3>Result: tie</h3><p>Two or more candidates share the top count of ${lead.votes} votes.</p></div>`
        : `<div class="winner"><h3>Winner: ${esc(e.candidates[lead.index].name)}</h3><p>${lead.votes} of ${total} votes, computed from on-chain data.</p></div>`;
  }

  app.innerHTML = `
    <a class="back" href="#/">&larr; All elections</a>
    <div class="ballot">
      <div>
        <div class="panel">
          <div class="tags"><span class="tag ${phase.key}">${phase.label}</span><span class="tag">${e.restricted ? "Restricted" : "Open"}</span></div>
          <h1>${esc(e.title)}</h1>
          <p class="by">${esc(e.description)}</p>
          <p class="by">Organiser ${short(e.organiser)}${isMe(e.organiser) ? " (you)" : ""} &middot; ${fmtDate(e.startTime)} to ${fmtDate(e.endTime)}</p>
          <div class="status ${status.tone}">${status.text}</div>
          <form id="ballotForm">
            ${e.candidates.map((c, i) => `
              <label class="option ${canVote ? "" : "disabled"}">
                <input type="radio" name="cand" value="${i}" ${canVote ? "" : "disabled"} />
                <div><b>${esc(c.name)}</b>${c.info ? `<small>${esc(c.info)}</small>` : ""}</div>
              </label>`).join("")}
            ${canVote ? `<button class="btn primary" type="submit" style="width:100%;margin-top:6px">Cast my vote</button>` : ""}
          </form>
        </div>
        ${isMe(e.organiser) && e.restricted && phase.key !== "ended" ? `
          <div class="panel">
            <h3>Organiser panel</h3>
            <p class="by">Register wallet addresses that may vote. Separate them with commas, spaces or new lines.</p>
            <textarea id="regList" rows="4" placeholder="0x..."></textarea>
            <button class="btn primary" id="regBtn" style="margin-top:10px">Register voters</button>
          </div>` : ""}
      </div>
      <div>
        <div class="panel">
          ${winner}
          <h3>${phase.key === "ended" ? "Final results" : "Live results"}</h3>
          <div class="meta">
            <div><b>${total}</b><span>Votes</span></div>
            <div><b>${e.restricted ? e.registeredCount : "Any"}</b><span>Eligible</span></div>
            <div><b>${turnout}</b><span>Turnout</span></div>
          </div>
          ${resultBars(e)}
        </div>
        <div class="panel">
          <h3>Recent votes</h3>
          <div id="voteList"><p class="by">Loading...</p></div>
        </div>
      </div>
    </div>`;

  const form = $("ballotForm");
  form.querySelectorAll(".option").forEach((opt) => {
    opt.onclick = () => {
      if (!canVote) return;
      form.querySelectorAll(".option").forEach((o) => o.classList.remove("selected"));
      opt.classList.add("selected");
    };
  });
  form.onsubmit = (ev) => {
    ev.preventDefault();
    const pick = form.querySelector("input[name=cand]:checked");
    if (!pick) return toast("Select a candidate first.", "error");
    castVote(id, Number(pick.value));
  };
  const reg = $("regBtn");
  if (reg) reg.onclick = () => registerVoters(id, $("regList").value);
  loadVotes(id).catch(() => { const el = $("voteList"); if (el) el.innerHTML = `<p class="by">Could not load events.</p>`; });
}

// newest votes first, read from the contract's VoteCast events
async function loadVotes(id) {
  const events = await contract.queryFilter(contract.filters.VoteCast(id));
  const el = $("voteList");
  if (!el) return;
  el.innerHTML = events.length
    ? events.slice(-8).reverse().map((ev) => `
      <div class="vote-row">${avatar(ev.args.voter)}
        <span>${short(ev.args.voter)}${isMe(ev.args.voter) ? " (you)" : ""} voted</span>
        <small>block #${ev.blockNumber} &middot; tx ${short(ev.transactionHash)}</small></div>`).join("")
    : `<p class="by" style="margin-top:12px">No votes yet.</p>`;
}

function renderCreate() {
  const app = $("app");
  const cands = [{ name: "", info: "" }, { name: "", info: "" }];

  app.innerHTML = `
    <div class="create">
      <form class="panel" id="createForm">
        <h1>Create election</h1>
        <p class="by">The rules you set here are stored in the smart contract and cannot be changed later.</p>
        <div class="field"><label for="title">Title</label><input id="title" required maxlength="80" placeholder="Class Representative 2026" /></div>
        <div class="field"><label for="description">Description</label><textarea id="description" rows="2" placeholder="What is this election about?"></textarea></div>
        <div class="field">
          <label>Candidates (2 to 10)</label>
          <div id="candList"></div>
          <button type="button" class="btn small" id="addCand">+ Add candidate</button>
        </div>
        <div class="row2">
          <div class="field"><label for="delay">Opens after (minutes)</label><input id="delay" type="number" min="0" value="0" /><div class="hint">0 = immediately</div></div>
          <div class="field"><label for="duration">Duration (hours)</label><input id="duration" type="number" min="1" max="720" value="24" /><div class="hint">1 to 720 hours</div></div>
        </div>
        <div class="field"><label class="toggle"><input type="checkbox" id="restricted" /> Restricted (only registered wallets can vote)</label></div>
        <div class="field" id="votersField" style="display:none">
          <label for="voters">Voter wallet addresses</label>
          <textarea id="voters" rows="4" placeholder="0xabc..., 0xdef..."></textarea>
          <div class="hint">These are registered in a second transaction right after the election is created.</div>
        </div>
        <button class="btn primary" type="submit" style="width:100%">Create election</button>
      </form>
      <div>
        <p class="by">Live preview</p>
        <div id="preview"></div>
      </div>
    </div>`;

  const list = $("candList");
  const draw = () => {
    list.innerHTML = cands.map((c, i) => `
      <div class="cand-row">
        <input data-i="${i}" data-k="name" placeholder="Candidate ${i + 1}" value="${esc(c.name)}" />
        <input data-i="${i}" data-k="info" placeholder="Manifesto line (optional)" value="${esc(c.info)}" />
        <button type="button" class="btn small" data-del="${i}" ${cands.length <= 2 ? "disabled" : ""}>&times;</button>
      </div>`).join("");
    list.querySelectorAll("input").forEach((inp) => (inp.oninput = () => { cands[inp.dataset.i][inp.dataset.k] = inp.value.trim(); preview(); }));
    list.querySelectorAll("[data-del]").forEach((b) => (b.onclick = () => { cands.splice(Number(b.dataset.del), 1); draw(); preview(); }));
    $("addCand").disabled = cands.length >= 10;
  };
  const preview = () => {
    const delay = Number($("delay").value || 0) * 60;
    const fake = {
      id: elections.length,
      title: $("title").value || "Untitled election",
      description: $("description").value,
      organiser: account || ethers.ZeroAddress,
      startTime: chainNow + delay,
      endTime: chainNow + delay + Number($("duration").value || 1) * 3600,
      restricted: $("restricted").checked,
      totalVotes: 0,
      registeredCount: 0,
      candidates: cands.filter((c) => c.name).map((c) => ({ ...c, votes: 0 })),
      voted: false,
      registered: false,
    };
    $("preview").innerHTML = card(fake).replace(/^\s*<a /, "<div ").replace(/<\/a>\s*$/, "</div>");
  };

  $("addCand").onclick = () => { if (cands.length < 10) { cands.push({ name: "", info: "" }); draw(); } };
  $("restricted").onchange = () => { $("votersField").style.display = $("restricted").checked ? "block" : "none"; preview(); };
  ["title", "description", "delay", "duration"].forEach((id) => ($(id).oninput = preview));
  $("createForm").onsubmit = (ev) => createElection(ev, cands);
  draw();
  preview();
}

function renderHow() {
  const steps = [
    ["Connect MetaMask", "Your wallet address is your voter identity. The private key never leaves MetaMask."],
    ["Organiser creates an election", "Title, 2 to 10 candidates, the voting window and whether it is open or restricted are stored in the smart contract."],
    ["Voters are registered", "For restricted elections the organiser registers wallet addresses. Open polls accept any wallet."],
    ["Cast one vote", "The contract checks the time window, registration and that you have not voted before. Then it records your vote."],
    ["Results are public", "Tallies are read straight from the contract and every vote emits a VoteCast event anyone can audit."],
    ["Winner from on-chain data", "After closing, getWinner() returns the leading candidate or reports a tie. Nobody can change it."],
  ];
  $("app").innerHTML = `
    <div class="panel"><h1>How it works</h1><p class="by">VoteChain has three layers: this website, your MetaMask wallet and the Voting smart contract on Ethereum.</p></div>
    <div class="steps">${steps.map(([t, d], i) => `<div class="panel"><div class="step-num">${i + 1}</div><h3>${t}</h3><p class="by">${d}</p></div>`).join("")}</div>
    <div class="panel">
      <h3>Rules enforced by the contract</h3>
      <ul>
        <li>One wallet, one vote per election. A second vote reverts with "Already voted".</li>
        <li>Votes before the start time or after the end time are rejected.</li>
        <li>In a restricted election, unregistered wallets are rejected with "Not a registered voter".</li>
        <li>Only the organiser can register voters, and only before the election ends.</li>
        <li>Votes cannot be changed or deleted by anyone, including the organiser.</li>
      </ul>
    </div>`;
}

// ---------- Transactions ----------
async function sendTx(label, txPromise, reload = true) {
  try {
    toast(`${label}: confirm in MetaMask...`, "info", 0);
    const tx = await txPromise;
    toast(`${label}: waiting for block confirmation (${short(tx.hash)})...`, "info", 0);
    const receipt = await tx.wait();
    toast(`${label} successful!`, "success");
    if (reload) {
      await renderWallet();
      await refresh();
    }
    return receipt;
  } catch (err) {
    toast(errorMessage(err), "error");
    return null;
  }
}

function parseAddresses(text) {
  const list = text.split(/[\s,]+/).filter(Boolean);
  const bad = list.filter((a) => !ethers.isAddress(a));
  if (bad.length) throw new Error(`Not a valid address: ${bad[0]}`);
  return [...new Set(list.map((a) => ethers.getAddress(a)))];
}

async function createElection(ev, cands) {
  ev.preventDefault();
  if (!account) await connectWallet();
  if (!account) return;
  const named = cands.filter((c) => c.name);
  if (named.length < 2) return toast("Add at least two candidates.", "error");
  let voters = [];
  try {
    if ($("restricted").checked) voters = parseAddresses($("voters").value);
  } catch (err) {
    return toast(err.message, "error");
  }
  const receipt = await sendTx("Create election", contract.createElection(
    $("title").value.trim(), $("description").value.trim(),
    named.map((c) => c.name), named.map((c) => c.info),
    BigInt($("delay").value), BigInt($("duration").value), $("restricted").checked
  ), voters.length === 0);
  if (!receipt) return;
  // the new election's id comes from the ElectionCreated event in the receipt
  const id = receipt.logs.map((l) => contract.interface.parseLog(l)).find((l) => l?.name === "ElectionCreated").args.id;
  if (voters.length) await sendTx(`Register ${voters.length} voters`, contract.registerVoters(id, voters));
  location.hash = `#/election/${id}`;
}

async function castVote(id, candidate) {
  if (!account) return connectWallet();
  await sendTx("Vote", contract.vote(id, candidate));
}

async function registerVoters(id, text) {
  let voters;
  try {
    voters = parseAddresses(text);
  } catch (err) {
    return toast(err.message, "error");
  }
  if (!voters.length) return toast("Paste at least one address.", "error");
  await sendTx(`Register ${voters.length} voters`, contract.registerVoters(id, voters));
}

// ---------- Boot ----------
window.addEventListener("hashchange", render);

if (window.ethereum) {
  window.ethereum.on?.("accountsChanged", () => location.reload());
  window.ethereum.on?.("chainChanged", () => location.reload());
}

(async function init() {
  $("connectBtn").onclick = connectWallet;
  initReadOnly();
  await refresh();
  // reconnect silently if MetaMask already trusts this site
  if (window.ethereum && window.CONTRACT_ADDRESS) {
    const accs = await window.ethereum.request({ method: "eth_accounts" }).catch(() => []);
    if (accs.length) await connectWallet();
  }
  // keep countdowns and phases fresh
  setInterval(() => { if (!document.querySelector("input:focus, textarea:focus")) refresh(); }, 15000);
})();
