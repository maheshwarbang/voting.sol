const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-toolbox/network-helpers");

const HOUR = 3600;

describe("Voting", function () {
  let voting, organiser, alice, bob, carol;

  beforeEach(async function () {
    [organiser, alice, bob, carol] = await ethers.getSigners();
    const Voting = await ethers.getContractFactory("Voting");
    voting = await Voting.deploy();
    await voting.waitForDeployment();

    // election 0: restricted class election, election 1: open poll (both live for 24 hours)
    await voting.createElection("Class Rep", "SY CSE", ["A", "B", "C"], ["x", "y", "z"], 0, 24, true);
    await voting.createElection("Open Poll", "", ["Yes", "No"], ["", ""], 0, 24, false);
  });

  it("creates elections with the right data", async function () {
    expect(await voting.electionCount()).to.equal(2);
    const e = await voting.elections(0);
    expect(e.organiser).to.equal(organiser.address);
    expect(e.title).to.equal("Class Rep");
    expect(e.restricted).to.equal(true);
    expect(e.endTime - e.startTime).to.equal(24n * BigInt(HOUR));
    const list = await voting.getElections();
    expect(list.length).to.equal(2);
    expect((await voting.getCandidates(0)).length).to.equal(3);
  });

  it("validates election input", async function () {
    await expect(voting.createElection("", "", ["A", "B"], ["", ""], 0, 1, false)).to.be.revertedWith("Title required");
    await expect(voting.createElection("T", "", ["A"], [""], 0, 1, false)).to.be.revertedWith("Need 2-10 candidates");
    await expect(voting.createElection("T", "", ["A", "B"], [""], 0, 1, false)).to.be.revertedWith("Info length mismatch");
    await expect(voting.createElection("T", "", ["A", "B"], ["", ""], 0, 0, false)).to.be.revertedWith("Duration must be 1-720 hours");
    await expect(voting.createElection("T", "", ["A", ""], ["", ""], 0, 1, false)).to.be.revertedWith("Empty candidate name");
  });

  it("lets only the organiser register voters, and only for restricted elections", async function () {
    await expect(voting.connect(alice).registerVoters(0, [bob.address])).to.be.revertedWith("Only organiser");
    await expect(voting.registerVoters(1, [bob.address])).to.be.revertedWith("Election is open to everyone");
    await expect(voting.registerVoters(5, [bob.address])).to.be.revertedWith("Election does not exist");

    // duplicates and the zero address are ignored
    await expect(voting.registerVoters(0, [alice.address, alice.address, ethers.ZeroAddress]))
      .to.emit(voting, "VoterRegistered").withArgs(0, alice.address);
    expect((await voting.elections(0)).registeredCount).to.equal(1);

    await time.increase(25 * HOUR);
    await expect(voting.registerVoters(0, [bob.address])).to.be.revertedWith("Election has ended");
  });

  it("allows only registered wallets in a restricted election", async function () {
    await voting.registerVoters(0, [alice.address]);
    await expect(voting.connect(bob).vote(0, 1)).to.be.revertedWith("Not a registered voter");
    await expect(voting.connect(alice).vote(0, 1)).to.emit(voting, "VoteCast").withArgs(0, alice.address, 1);
    expect((await voting.getCandidates(0))[1].votes).to.equal(1);
  });

  it("lets any wallet vote in an open election", async function () {
    await voting.connect(alice).vote(1, 0);
    await voting.connect(bob).vote(1, 1);
    await voting.connect(carol).vote(1, 1);
    const c = await voting.getCandidates(1);
    expect(c[0].votes).to.equal(1);
    expect(c[1].votes).to.equal(2);
    expect((await voting.elections(1)).totalVotes).to.equal(3);
  });

  it("allows one vote per wallet", async function () {
    await voting.connect(alice).vote(1, 0);
    await expect(voting.connect(alice).vote(1, 1)).to.be.revertedWith("Already voted");
    expect(await voting.hasVoted(1, alice.address)).to.equal(true);
    expect((await voting.elections(1)).totalVotes).to.equal(1);
  });

  it("rejects invalid candidates and votes outside the window", async function () {
    await expect(voting.connect(alice).vote(1, 5)).to.be.revertedWith("Invalid candidate");
    await voting.createElection("Later", "", ["A", "B"], ["", ""], 60, 1, false);
    await expect(voting.connect(alice).vote(2, 0)).to.be.revertedWith("Voting has not started");
    await time.increase(25 * HOUR);
    await expect(voting.connect(alice).vote(1, 0)).to.be.revertedWith("Voting has ended");
  });

  it("reports the winner and ties", async function () {
    await voting.connect(alice).vote(1, 1);
    await voting.connect(bob).vote(1, 1);
    await voting.connect(carol).vote(1, 0);
    let [index, votes, tie] = await voting.getWinner(1);
    expect([index, votes, tie]).to.deep.equal([1n, 2n, false]);

    await voting.registerVoters(0, [alice.address, bob.address]);
    await voting.connect(alice).vote(0, 0);
    await voting.connect(bob).vote(0, 2);
    [index, votes, tie] = await voting.getWinner(0);
    expect(tie).to.equal(true);
  });
});
