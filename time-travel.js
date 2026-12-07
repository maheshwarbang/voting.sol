// Moves the local blockchain clock forward so elections close early in a demo.
// Usage: npx hardhat run scripts/time-travel.js --network localhost
// Optional: HOURS=5 npx hardhat run scripts/time-travel.js --network localhost
const hre = require("hardhat");

async function main() {
  if (hre.network.name !== "localhost" && hre.network.name !== "hardhat") {
    throw new Error("Time travel only works on a local Hardhat network.");
  }
  const hours = Number(process.env.HOURS || 721); // default: past the longest possible election
  await hre.network.provider.send("evm_increaseTime", [hours * 3600]);
  await hre.network.provider.send("evm_mine");
  const block = await hre.ethers.provider.getBlock("latest");
  console.log(`Moved forward ${hours} hours. Chain time is now ${new Date(block.timestamp * 1000).toISOString()}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
