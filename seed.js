// Creates five demo elections on the local network:
// live (restricted), ended with a winner, upcoming, open poll and a restricted class election.
// Run after `npm run deploy:local`.
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

function readAddress() {
  const file = path.join(__dirname, "..", "frontend", "contract-config.js");
  if (!fs.existsSync(file)) throw new Error("frontend/contract-config.js not found. Run `npm run deploy:local` first.");
  const match = fs.readFileSync(file, "utf8").match(/CONTRACT_ADDRESS = "(0x[0-9a-fA-F]{40})"/);
  if (!match) throw new Error("No contract address in contract-config.js. Run `npm run deploy:local` first.");
  return match[1];
}

async function main() {
  const signers = await hre.ethers.getSigners();
  const [organiser] = signers;
  const voting = await hre.ethers.getContractAt("Voting", readAddress(), organiser);
  const voters = signers.slice(12, 16).map((s) => s.address); // accounts #12-#15

  const create = async (title, desc, names, info, delayMin, hours, restricted) => {
    const tx = await voting.createElection(title, desc, names, info, delayMin, hours, restricted);
    const receipt = await tx.wait();
    const log = receipt.logs.map((l) => voting.interface.parseLog(l)).find((l) => l && l.name === "ElectionCreated");
    console.log(`Created #${log.args.id}: ${title}`);
    return log.args.id;
  };

  // 1. Live restricted election
  const live = await create(
    "Class Representative 2026",
    "Elect the class representative for SY CSE (IoT, Cybersecurity and Blockchain).",
    ["Aarav Mehta", "Diya Sharma", "Kabir Rao"],
    ["Better lab hours", "Monthly hackathons", "Open feedback forms"],
    0, 48, true
  );
  await (await voting.registerVoters(live, voters)).wait();
  await (await voting.connect(signers[12]).vote(live, 1)).wait();
  await (await voting.connect(signers[13]).vote(live, 0)).wait();

  // 2. Election that will be ended with a winner
  const ended = await create(
    "Tech Fest Theme",
    "Pick the theme for this year's technical festival.",
    ["Cyberpunk", "Space Odyssey", "Green Future"],
    ["Neon and hacking", "Rockets and stars", "Sustainability"],
    0, 1, false
  );
  for (const i of [1, 2, 3, 4, 5]) {
    await (await voting.connect(signers[i]).vote(ended, i % 3 === 0 ? 0 : 1)).wait();
  }

  // Move the clock past the end of the 1-hour election, then create the rest
  await hre.network.provider.send("evm_increaseTime", [2 * 3600]);
  await hre.network.provider.send("evm_mine");

  // 3. Upcoming election
  await create(
    "Sports Secretary",
    "Voting opens in two hours.",
    ["Rohan Iyer", "Sneha Patil"],
    ["Inter-college leagues", "New gym equipment"],
    120, 24, false
  );

  // 4. Open poll
  const open = await create(
    "Canteen Menu Poll",
    "Open to every wallet. What should be added to the canteen menu?",
    ["Pav Bhaji", "Masala Dosa", "Veg Biryani", "Pasta"],
    ["", "", "", ""],
    0, 72, false
  );
  await (await voting.connect(signers[6]).vote(open, 1)).wait();
  await (await voting.connect(signers[7]).vote(open, 1)).wait();
  await (await voting.connect(signers[8]).vote(open, 2)).wait();

  // 5. Restricted club election
  const club = await create(
    "Blockchain Club President",
    "Restricted to registered club members.",
    ["Ishaan Kulkarni", "Meera Nair"],
    ["Weekly workshops", "Industry talks"],
    0, 24, true
  );
  await (await voting.registerVoters(club, voters)).wait();

  console.log("Seed complete.");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
