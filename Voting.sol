// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Voting - decentralised elections with one-wallet-one-vote
/// @notice Anyone can organise an election with a list of candidates and a voting window.
/// A "restricted" election only accepts wallets the organiser has registered
/// (e.g. students of one class); an open election accepts any wallet.
/// Every wallet can vote once, votes cannot be changed, and the tally is public.
contract Voting {
    struct Election {
        address organiser;
        string title;
        string description;
        uint256 startTime; // unix timestamp voting opens
        uint256 endTime; // unix timestamp voting closes
        bool restricted; // true = only registered voters may vote
        uint256 totalVotes;
        uint256 registeredCount;
    }

    struct Candidate {
        string name;
        string info; // party / manifesto line
        uint256 votes;
    }

    uint256 public electionCount;
    mapping(uint256 => Election) public elections;
    mapping(uint256 => Candidate[]) private candidates;

    // electionId => voter => flags
    mapping(uint256 => mapping(address => bool)) public isRegistered;
    mapping(uint256 => mapping(address => bool)) public hasVoted;

    event ElectionCreated(uint256 indexed id, address indexed organiser, string title, uint256 startTime, uint256 endTime);
    event VoterRegistered(uint256 indexed id, address indexed voter);
    event VoteCast(uint256 indexed id, address indexed voter, uint256 indexed candidate);

    modifier exists(uint256 _id) {
        require(_id < electionCount, "Election does not exist");
        _;
    }

    modifier onlyOrganiser(uint256 _id) {
        require(msg.sender == elections[_id].organiser, "Only organiser");
        _;
    }

    /// @param _names candidate names (2 - 10)
    /// @param _info one line per candidate (same length as _names)
    /// @param _startDelayMinutes minutes until voting opens (0 = immediately)
    /// @param _durationHours how long voting stays open (1 - 720 hours)
    function createElection(
        string calldata _title,
        string calldata _description,
        string[] calldata _names,
        string[] calldata _info,
        uint256 _startDelayMinutes,
        uint256 _durationHours,
        bool _restricted
    ) external returns (uint256 id) {
        require(bytes(_title).length > 0, "Title required");
        require(_names.length >= 2 && _names.length <= 10, "Need 2-10 candidates");
        require(_info.length == _names.length, "Info length mismatch");
        require(_durationHours >= 1 && _durationHours <= 720, "Duration must be 1-720 hours");

        id = electionCount++;
        Election storage e = elections[id];
        e.organiser = msg.sender;
        e.title = _title;
        e.description = _description;
        e.startTime = block.timestamp + _startDelayMinutes * 1 minutes;
        e.endTime = e.startTime + _durationHours * 1 hours;
        e.restricted = _restricted;

        for (uint256 i = 0; i < _names.length; i++) {
            require(bytes(_names[i]).length > 0, "Empty candidate name");
            candidates[id].push(Candidate(_names[i], _info[i], 0));
        }

        emit ElectionCreated(id, msg.sender, _title, e.startTime, e.endTime);
    }

    /// @notice Organiser adds eligible wallets to a restricted election (before it ends).
    function registerVoters(uint256 _id, address[] calldata _voters) external exists(_id) onlyOrganiser(_id) {
        Election storage e = elections[_id];
        require(e.restricted, "Election is open to everyone");
        require(block.timestamp < e.endTime, "Election has ended");

        for (uint256 i = 0; i < _voters.length; i++) {
            address v = _voters[i];
            if (v != address(0) && !isRegistered[_id][v]) {
                isRegistered[_id][v] = true;
                e.registeredCount++;
                emit VoterRegistered(_id, v);
            }
        }
    }

    /// @notice Cast one vote for a candidate. Each wallet can vote only once per election.
    function vote(uint256 _id, uint256 _candidate) external exists(_id) {
        Election storage e = elections[_id];
        require(block.timestamp >= e.startTime, "Voting has not started");
        require(block.timestamp < e.endTime, "Voting has ended");
        require(!e.restricted || isRegistered[_id][msg.sender], "Not a registered voter");
        require(!hasVoted[_id][msg.sender], "Already voted");
        require(_candidate < candidates[_id].length, "Invalid candidate");

        hasVoted[_id][msg.sender] = true;
        candidates[_id][_candidate].votes++;
        e.totalVotes++;

        emit VoteCast(_id, msg.sender, _candidate);
    }

    function getCandidates(uint256 _id) external view exists(_id) returns (Candidate[] memory) {
        return candidates[_id];
    }

    /// @notice Leading candidate index, its vote count, and whether it is tied with another.
    function getWinner(uint256 _id) external view exists(_id) returns (uint256 index, uint256 votes, bool tie) {
        Candidate[] storage list = candidates[_id];
        for (uint256 i = 0; i < list.length; i++) {
            if (list[i].votes > votes) {
                index = i;
                votes = list[i].votes;
                tie = false;
            } else if (list[i].votes == votes && i != index) {
                tie = true;
            }
        }
    }

    /// @notice Returns every election so the frontend can render them in one call.
    function getElections() external view returns (Election[] memory all) {
        all = new Election[](electionCount);
        for (uint256 i = 0; i < electionCount; i++) {
            all[i] = elections[i];
        }
    }
}
