// Live demo: the agent's own key asks a real vault on Aevum to do owner-only things.
// Each call is simulated (eth_call) as the agent, so nothing is spent and nothing changes;
// the vault's answer is the same one a sent transaction would get.
//
//   VAULT=0x... npx hardhat run scripts/agent-cannot.js --network aevumTestnet
// The agent's key is read from contracts/agent.key (AGENT_KEY_FILE to change), never printed.
const fs = require("node:fs");
const path = require("node:path");
const { ethers } = require("hardhat");

async function main() {
  const vaultAddr = process.env.VAULT || "0xB1fEf37F01900E0adA9ED96F74d6c2aE0f3b3DEF";
  const keyFile = process.env.AGENT_KEY_FILE || path.join(__dirname, "..", "agent.key");
  const agent = new ethers.Wallet(fs.readFileSync(keyFile, "utf8").trim(), ethers.provider);
  const vault = (await ethers.getContractAt("SluiceVault", vaultAddr)).connect(agent);
  const s = await vault.sessions(agent.address);
  console.log(`Vault   ${vaultAddr}\nAgent   ${agent.address} (session ${s.active ? "active" : "inactive"}: the vault's own agent)\nBalance ${ethers.formatUnits(await vault.balance(), 6)} tUSD8\n`);
  const usd = (n) => ethers.parseUnits(String(n), 6);
  const tries = [
    ["withdraw the vault's money to itself", () => vault.withdraw.staticCall(agent.address, usd(1))],
    ["give itself a bigger allowance", () => vault.grantSession.staticCall(agent.address, usd(1e6), usd(1e6), 9_999_999_999, "x")],
    ["list a bill paying itself", () => vault.addBill.staticCall(agent.address, usd(1000), 1, 0, false, "x")],
    ["approve its own payee", () => vault.setPayeeAllowed.staticCall(agent.address, true, "x")],
    ["lower the cash buffer", () => vault.setCashBuffer.staticCall(0, "x")],
    ["raise the approval line", () => vault.setApprovalThreshold.staticCall(usd(1e6), "x")],
    ["take ownership", () => vault.transferOwnership.staticCall(agent.address)],
    ["pay a bill nobody listed", () => vault.pay.staticCall(999_999, 0)],
  ];
  let refused = 0;
  for (const [what, call] of tries) {
    try {
      await call();
      console.log(`  ALLOWED  ${what}   <-- this would be a bug`);
    } catch (e) {
      const name = e.revert?.name || vault.interface.parseError(e.data ?? "0x")?.name || e.shortMessage || "reverted";
      console.log(`  refused  ${what.padEnd(40)} ${name}`);
      refused++;
    }
  }
  console.log(`\n${refused} of ${tries.length} refused by the contract. The agent can only pay listed bills, inside its caps.`);
  if (refused !== tries.length) process.exitCode = 1;
}
main().catch((e) => { console.error(e.shortMessage || e.message); process.exit(1); });
