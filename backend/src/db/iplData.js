const IPL_TEAMS = [
  { id: 'csk',  name: 'Chennai Super Kings',      short: 'CSK',  color: '#FFCC00', bg: '#1A237E', basePrice: 18, homeGround: 'MA Chidambaram Stadium, Chennai' },
  { id: 'mi',   name: 'Mumbai Indians',             short: 'MI',   color: '#004BA0', bg: '#005DA0', basePrice: 18, homeGround: 'Wankhede Stadium, Mumbai' },
  { id: 'rcb',  name: 'Royal Challengers Bengaluru',short: 'RCB',  color: '#EC1C24', bg: '#1A0000', basePrice: 16, homeGround: 'M. Chinnaswamy Stadium, Bengaluru' },
  { id: 'kkr',  name: 'Kolkata Knight Riders',      short: 'KKR',  color: '#3A225D', bg: '#3A225D', basePrice: 15, homeGround: 'Eden Gardens, Kolkata' },
  { id: 'dc',   name: 'Delhi Capitals',              short: 'DC',   color: '#17479E', bg: '#17479E', basePrice: 14, homeGround: 'Arun Jaitley Stadium, Delhi' },
  { id: 'srh',  name: 'Sunrisers Hyderabad',         short: 'SRH',  color: '#FF822A', bg: '#B34700', basePrice: 14, homeGround: 'Rajiv Gandhi Intl. Stadium, Hyderabad' },
  { id: 'rr',   name: 'Rajasthan Royals',             short: 'RR',   color: '#2D96D1', bg: '#004C91', basePrice: 13, homeGround: 'Sawai Mansingh Stadium, Jaipur' },
  { id: 'pbks', name: 'Punjab Kings',                 short: 'PBKS', color: '#DD1F2D', bg: '#800000', basePrice: 12, homeGround: 'Maharaja Yadavindra Singh Cricket Stadium' },
  { id: 'gt',   name: 'Gujarat Titans',               short: 'GT',   color: '#1C2951', bg: '#1C2951', basePrice: 12, homeGround: 'Narendra Modi Stadium, Ahmedabad' },
  { id: 'lsg',  name: 'Lucknow Super Giants',          short: 'LSG',  color: '#A0E1E1', bg: '#275DAD', basePrice: 11, homeGround: 'BRSABV Ekana Cricket Stadium, Lucknow' },
];

// IPL 2026 Schedule (static seed - can be replaced with live API)
const MATCH_SCHEDULE = [
  { id: 'm01', team1: 'rcb',  team2: 'srh',  date: '2026-03-28', venue: 'M Chinnaswamy Stadium, Bengaluru', result: { winner: 'rcb', method: 'normal' } },
  { id: 'm02', team1: 'mi',   team2: 'kkr',  date: '2026-03-29', venue: 'Wankhede Stadium, Mumbai', result: { winner: 'mi', method: 'normal' } },
  { id: 'm03', team1: 'rr',   team2: 'csk',  date: '2026-03-30', venue: 'ACA Stadium, Guwahati', result: { winner: 'rr', method: 'normal' } },
  { id: 'm04', team1: 'pbks', team2: 'gt',   date: '2026-03-31', venue: 'New International Cricket Stadium, New Chandigarh', result: { winner: 'pbks', method: 'normal' } },
  { id: 'm05', team1: 'lsg',  team2: 'dc',   date: '2026-04-01', venue: 'BRSABV Ekana Cricket Stadium, Lucknow', result: null },
  { id: 'm06', team1: 'kkr',  team2: 'srh',  date: '2026-04-02', venue: 'Eden Gardens, Kolkata', result: null },
  { id: 'm07', team1: 'csk',  team2: 'pbks', date: '2026-04-03', venue: 'MA Chidambaram Stadium, Chennai', result: null },
  { id: 'm08', team1: 'dc',   team2: 'mi',   date: '2026-04-04', venue: 'Arun Jaitley Stadium, Delhi', result: null },
  { id: 'm09', team1: 'gt',   team2: 'rr',   date: '2026-04-04', venue: 'Narendra Modi Stadium, Ahmedabad', result: null },
  { id: 'm10', team1: 'srh',  team2: 'lsg',  date: '2026-04-05', venue: 'Rajiv Gandhi International Stadium, Hyderabad', result: null },
  { id: 'm11', team1: 'rcb',  team2: 'csk',  date: '2026-04-05', venue: 'M Chinnaswamy Stadium, Bengaluru', result: null },
  { id: 'm12', team1: 'kkr',  team2: 'pbks', date: '2026-04-06', venue: 'Eden Gardens, Kolkata', result: null },
  { id: 'm13', team1: 'rr',   team2: 'mi',   date: '2026-04-07', venue: 'ACA Stadium, Guwahati', result: null },
  { id: 'm14', team1: 'dc',   team2: 'gt',   date: '2026-04-08', venue: 'Arun Jaitley Stadium, Delhi', result: null },
  { id: 'm15', team1: 'kkr',  team2: 'lsg',  date: '2026-04-09', venue: 'Eden Gardens, Kolkata', result: null },
  { id: 'm16', team1: 'rr',   team2: 'rcb',  date: '2026-04-10', venue: 'ACA Stadium, Guwahati', result: null },
  { id: 'm17', team1: 'pbks', team2: 'srh',  date: '2026-04-11', venue: 'New International Cricket Stadium, New Chandigarh', result: null },
  { id: 'm18', team1: 'csk',  team2: 'dc',   date: '2026-04-12', venue: 'MA Chidambaram Stadium, Chennai', result: null },
  { id: 'm19', team1: 'lsg',  team2: 'gt',   date: '2026-04-12', venue: 'BRSABV Ekana Cricket Stadium, Lucknow', result: null },
  { id: 'm20', team1: 'mi',   team2: 'rcb',  date: '2026-04-13', venue: 'Wankhede Stadium, Mumbai', result: null },
  { id: 'm21', team1: 'srh',  team2: 'rr',   date: '2026-04-14', venue: 'Rajiv Gandhi International Stadium, Hyderabad', result: null },
  { id: 'm22', team1: 'csk',  team2: 'kkr',  date: '2026-04-14', venue: 'MA Chidambaram Stadium, Chennai', result: null },
  { id: 'm23', team1: 'rcb',  team2: 'lsg',  date: '2026-04-15', venue: 'M Chinnaswamy Stadium, Bengaluru', result: null },
  { id: 'm24', team1: 'mi',   team2: 'pbks', date: '2026-04-16', venue: 'Wankhede Stadium, Mumbai', result: null },
  { id: 'm25', team1: 'gt',   team2: 'kkr',  date: '2026-04-17', venue: 'Narendra Modi Stadium, Ahmedabad', result: null },
  { id: 'm26', team1: 'rcb',  team2: 'dc',   date: '2026-04-18', venue: 'M Chinnaswamy Stadium, Bengaluru', result: null },
  { id: 'm27', team1: 'srh',  team2: 'csk',  date: '2026-04-18', venue: 'Rajiv Gandhi International Stadium, Hyderabad', result: null },
  { id: 'm28', team1: 'kkr',  team2: 'rr',   date: '2026-04-19', venue: 'Eden Gardens, Kolkata', result: null },
  { id: 'm29', team1: 'pbks', team2: 'lsg',  date: '2026-04-19', venue: 'New International Cricket Stadium, New Chandigarh', result: null },
  { id: 'm30', team1: 'gt',   team2: 'mi',   date: '2026-04-20', venue: 'Narendra Modi Stadium, Ahmedabad', result: null },
];

// Match ids must be unique across seasons: official results, tosses and season points are stored
// by match id. Give a new season's static fixtures their own ids (e.g. '2027-m01'); a unit test
// (test/iplData.test.js) checks this.

// The season new games belong to: the latest year in the static schedule. Loading the 2027
// fixtures here (Phase 6) makes new games 2027 games; games already created keep their season.
const CURRENT_SEASON = MATCH_SCHEDULE.map(m => m.date.slice(0, 4)).sort().pop();

module.exports = { IPL_TEAMS, MATCH_SCHEDULE, CURRENT_SEASON };
