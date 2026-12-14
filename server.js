const express = require("express");
const session = require("express-session");
const Database = require("better-sqlite3");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "change-moi";
const dbPath = process.env.DB_PATH || path.join(__dirname, "data", "kahoot.db");
require("fs").mkdirSync(path.dirname(dbPath), {recursive:true});
const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS rooms (
 code TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'lobby',
 created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS players (
 id TEXT PRIMARY KEY, room_code TEXT NOT NULL, name TEXT NOT NULL,
 is_admin INTEGER NOT NULL DEFAULT 0, joined_at TEXT NOT NULL,
 UNIQUE(room_code,name), FOREIGN KEY(room_code) REFERENCES rooms(code)
);
CREATE TABLE IF NOT EXISTS prompts (
 id TEXT PRIMARY KEY, room_code TEXT NOT NULL, text TEXT NOT NULL,
 source TEXT NOT NULL DEFAULT 'library', answer_type TEXT NOT NULL DEFAULT 'yes_no',
 FOREIGN KEY(room_code) REFERENCES rooms(code)
);
CREATE TABLE IF NOT EXISTS experiences (
 player_id TEXT NOT NULL, prompt_id TEXT NOT NULL, yes INTEGER NOT NULL, answer TEXT NOT NULL DEFAULT '',
 PRIMARY KEY(player_id,prompt_id)
);
CREATE TABLE IF NOT EXISTS questions (
 id TEXT PRIMARY KEY, room_code TEXT NOT NULL, prompt_id TEXT NOT NULL,
 position INTEGER NOT NULL, revealed INTEGER NOT NULL DEFAULT 0, unlocked INTEGER NOT NULL DEFAULT 0,
 target_id TEXT
);
CREATE TABLE IF NOT EXISTS guesses (
 player_id TEXT NOT NULL, question_id TEXT NOT NULL, target_id TEXT NOT NULL,
 PRIMARY KEY(player_id,question_id,target_id)
);
`);
const promptColumns = db.prepare("PRAGMA table_info(prompts)").all().map(column=>column.name);
if(!promptColumns.includes("answer_type")) db.exec("ALTER TABLE prompts ADD COLUMN answer_type TEXT NOT NULL DEFAULT 'yes_no'");
const experienceColumns = db.prepare("PRAGMA table_info(experiences)").all().map(column=>column.name);
if(!experienceColumns.includes("answer")) db.exec("ALTER TABLE experiences ADD COLUMN answer TEXT NOT NULL DEFAULT ''");
const questionColumns = db.prepare("PRAGMA table_info(questions)").all().map(column=>column.name);
if(!questionColumns.includes("target_id")) db.exec("ALTER TABLE questions ADD COLUMN target_id TEXT");
const legacyQuestions = db.prepare(`SELECT q.id,q.prompt_id,p.answer_type FROM questions q
 JOIN prompts p ON p.id=q.prompt_id WHERE q.target_id IS NULL AND p.answer_type!='yes_no'`).all();
const legacyTargets = db.prepare("SELECT player_id FROM experiences WHERE prompt_id=? AND yes=1");
const assignLegacyTarget = db.prepare("UPDATE questions SET target_id=? WHERE id=?");
for(const question of legacyQuestions){
 const targets=legacyTargets.all(question.prompt_id,question.answer_type);
 if(targets.length) assignLegacyTarget.run(targets[Math.floor(Math.random()*targets.length)].player_id,question.id);
}
app.use(express.json({limit:"5mb"}));
app.set("trust proxy",1);
app.use(session({
  secret: process.env.SESSION_SECRET || "replace-this-session-secret",
  resave:false, saveUninitialized:false,
  cookie:{httpOnly:true, sameSite:"lax", secure:process.env.NODE_ENV==="production", maxAge: 1000*60*60*12}
}));
app.use(express.static(path.join(__dirname,"public")));

const library = [
"qui est ce gosse"
].map(s=>s.trim());

function id(){return crypto.randomBytes(12).toString("hex")}
function code(){return crypto.randomBytes(3).toString("hex").toUpperCase()}
function cleanPromptText(value){
 if(typeof value!=="string") return null;
 const text=value.trim().replace(/\s+/g," ").slice(0,140);
 if(text.length<5) return null;
 return text.replace(/^(qui\s+)?(a déjà|a deja)\s+/i,"a déjà ");
}
function roomExists(c){return db.prepare("SELECT * FROM rooms WHERE code=?").get(c)}
function playerFor(req){return req.session.playerId ? db.prepare("SELECT * FROM players WHERE id=?").get(req.session.playerId) : null}
function adminOK(req){return req.session.adminRoom && req.session.adminRoom===req.body.code}
function roomState(code){
 const room=roomExists(code); if(!room) return null;
 const players=db.prepare("SELECT id,name,is_admin FROM players WHERE room_code=? ORDER BY joined_at").all(code);
 const prompts=db.prepare("SELECT * FROM prompts WHERE room_code=? ORDER BY rowid").all(code);
 const me= null;
 const questions=db.prepare(`SELECT q.id,q.position,q.revealed,q.unlocked,p.text AS prompt,p.answer_type
 FROM questions q JOIN prompts p ON p.id=q.prompt_id WHERE q.room_code=? ORDER BY q.position`).all(code);
 return {room,players,prompts,questions};
}
app.post("/api/admin/login",(req,res)=>{
 const {password}=req.body||{};
 if(password!==ADMIN_PASSWORD) return res.status(401).json({error:"Mot de passe incorrect."});
 req.session.isAdmin=true;
 req.session.save(err=>{
   if(err) return res.status(500).json({error:"Impossible d'enregistrer la session administrateur."});
   res.json({ok:true});
 });
});
app.post("/api/rooms",(req,res)=>{
 if(!req.session.isAdmin) return res.status(401).json({error:"Connexion administrateur requise."});
 const title=(req.body.title||"Soirée entre amis").slice(0,80);
 let c=code(); while(roomExists(c)) c=code();
 db.prepare("INSERT INTO rooms(code,title,created_at) VALUES(?,?,?)").run(c,title,new Date().toISOString());
 const insert=db.prepare("INSERT INTO prompts(id,room_code,text,source) VALUES(?,?,?,'library')");
 const tx=db.transaction(()=>library.forEach(t=>insert.run(id(),c,t)));
 tx(); req.session.adminRoom=c;
 res.json({code:c,title});
});
app.post("/api/rooms/:code/join",(req,res)=>{
 const c=req.params.code.toUpperCase(), room=roomExists(c);
 if(!room) return res.status(404).json({error:"Code de partie introuvable."});
 if(room.status!=="lobby") return res.status(409).json({error:"La partie a déjà commencé."});
 const name=(req.body.name||"").trim().slice(0,24);
 if(!name) return res.status(400).json({error:"Choisis un prénom ou pseudo."});
 const exists=db.prepare("SELECT id FROM players WHERE room_code=? AND lower(name)=lower(?)").get(c,name);
 if(exists) return res.status(409).json({error:"Ce prénom est déjà utilisé dans cette partie."});
 const pid=id();
 db.prepare("INSERT INTO players(id,room_code,name,is_admin,joined_at) VALUES(?,?,?,0,?)").run(pid,c,name,new Date().toISOString());
 req.session.playerId=pid;
 res.json({playerId:pid,room:room.title,code:c});
});
app.get("/api/state/:code",(req,res)=>{
 const c=req.params.code.toUpperCase(), state=roomState(c);
 if(!state) return res.status(404).json({error:"Partie introuvable."});
 const player=playerFor(req);
 const isAdmin=!!req.session.isAdmin && req.session.adminRoom===c;
 const own=player && player.room_code===c ? player : null;
 const answered=own ? db.prepare("SELECT prompt_id,yes,answer FROM experiences WHERE player_id=?").all(own.id) : [];
 const active=state.questions.find(q=>q.unlocked && !q.revealed);
 const revealed=state.questions.filter(q=>q.revealed);
 let questionDetails=null;
 const lastQ=state.questions.filter(q=>q.revealed).slice(-1)[0];
 let lastReveal=null;
 if(lastQ && own) lastReveal={questionId:lastQ.id,prompt:lastQ.prompt};
 if(active && (own||isAdmin)){
   questionDetails={id:active.id,position:active.position,prompt:active.prompt,answerType:active.answer_type,
     submitted:own?!!db.prepare("SELECT 1 FROM guesses WHERE player_id=? AND question_id=? LIMIT 1").get(own.id,active.id):false,
     options:state.players.map(p=>({id:p.id,name:p.name})),total:state.questions.length};
 }
 let scores=[];
 if((own||isAdmin) && revealed.length){
   scores=db.prepare("SELECT p.id,p.name FROM players p WHERE p.room_code=?").all(c);
   scores.forEach(s=>s.score=0);
   for(const q of revealed){
     const question=db.prepare("SELECT q.target_id,q.prompt_id,p.answer_type FROM questions q JOIN prompts p ON p.id=q.prompt_id WHERE q.id=?").get(q.id);
     const yesIds=question.answer_type==="yes_no"
       ? db.prepare("SELECT player_id FROM experiences WHERE prompt_id=? AND yes=1").all(question.prompt_id).map(x=>x.player_id).sort()
       : null;
     for(const s of scores){
       const picks=db.prepare("SELECT target_id FROM guesses WHERE player_id=? AND question_id=?").all(s.id,q.id).map(x=>x.target_id).sort();
       if(yesIds){
         if(picks.length===yesIds.length&&picks.every((playerId,index)=>playerId===yesIds[index])) s.score+=1000;
       }else if(question.target_id&&picks.includes(question.target_id)) s.score+=1000;
     }
   }
   scores.sort((a,b)=>b.score-a.score||a.name.localeCompare(b.name));
 }
 res.json({room:state.room,players:state.players,prompts:state.prompts.map(p=>({id:p.id,text:p.text,source:p.source,answer_type:p.answer_type})),
 questions:state.questions,player:own?{id:own.id,name:own.name,isAdmin:!!own.is_admin}:null,isAdmin,
 answered,question:questionDetails,lastReveal,scores});
});
app.post("/api/experiences",(req,res)=>{
 const p=playerFor(req); if(!p) return res.status(401).json({error:"Rejoins la partie."});
 const room=roomExists(p.room_code); if(room.status!=="lobby") return res.status(409).json({error:"Le questionnaire est fermé."});
 const items=Array.isArray(req.body.items)?req.body.items:[];
 if(!items.length) return res.status(400).json({error:"Aucune réponse à enregistrer."});
 const getPrompt=db.prepare("SELECT id,answer_type FROM prompts WHERE id=? AND room_code=?");
 const save=db.prepare("INSERT INTO experiences(player_id,prompt_id,yes,answer) VALUES(?,?,?,?) ON CONFLICT(player_id,prompt_id) DO UPDATE SET yes=excluded.yes,answer=excluded.answer");
 const validated=[];
 for(const item of items){
   const prompt=getPrompt.get(item.id,p.room_code);
   if(!prompt) return res.status(400).json({error:"Questionnaire invalide."});
   if(typeof item.answer!=="string") return res.status(400).json({error:"Réponse invalide."});
   const answer=prompt.answer_type==="yes_no" ? item.answer : item.answer.trim();
   if(prompt.answer_type==="yes_no" && !["yes","no"].includes(answer))
     return res.status(400).json({error:"Choisis oui ou non pour chaque question."});
   if(prompt.answer_type==="photo"){
     if(answer && (!/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(answer)||answer.length>950000))
       return res.status(400).json({error:"Photo invalide ou trop volumineuse (maximum 700 Ko)."});
   }else if(prompt.answer_type==="text" && answer.length>1000)
     return res.status(400).json({error:"La réponse texte ne peut pas dépasser 1 000 caractères."});
   validated.push({id:prompt.id,answer,yes:prompt.answer_type==="yes_no" ? (answer==="yes" ? 1:0) : (answer?1:0)});
 }
 const tx=db.transaction(()=>validated.forEach(item=>save.run(p.id,item.id,item.yes,item.answer)));
 tx(); res.json({ok:true});
});
app.post("/api/prompts",(req,res)=>{
 const c=(req.body.code||"").toUpperCase();
 if(!req.session.isAdmin||req.session.adminRoom!==c) return res.status(401).json({error:"Accès administrateur requis."});
 const room=roomExists(c); if(!room||room.status!=="lobby") return res.status(409).json({error:"Impossible de modifier les questions maintenant."});
 const text=cleanPromptText(req.body.text);
 if(!text) return res.status(400).json({error:"Question invalide ou trop courte."});
 const pid=id(); db.prepare("INSERT INTO prompts(id,room_code,text,source) VALUES(?,?,?,'custom')").run(pid,c,text);
 res.json({id:pid,text});
});
app.post("/api/prompts/:id/edit",(req,res)=>{
 const c=(req.body.code||"").toUpperCase();
 if(!req.session.isAdmin||req.session.adminRoom!==c) return res.status(401).json({error:"Accès administrateur requis."});
 const room=roomExists(c); if(!room||room.status!=="lobby") return res.status(409).json({error:"Impossible de modifier les questions maintenant."});
 const text=cleanPromptText(req.body.text);
 if(!text) return res.status(400).json({error:"Question invalide ou trop courte."});
 const prompt=db.prepare("SELECT text FROM prompts WHERE id=? AND room_code=?").get(req.params.id,c);
 if(!prompt) return res.status(404).json({error:"Question introuvable."});
 if(prompt.text!==text){
   db.transaction(()=>{
     db.prepare("UPDATE prompts SET text=? WHERE id=? AND room_code=?").run(text,req.params.id,c);
     db.prepare("DELETE FROM experiences WHERE prompt_id=?").run(req.params.id);
   })();
 }
 res.json({id:req.params.id,text});
});
app.post("/api/prompts/:id/delete",(req,res)=>{
 const c=(req.body.code||"").toUpperCase();
 if(!req.session.isAdmin||req.session.adminRoom!==c) return res.status(401).json({error:"Accès administrateur requis."});
 const room=roomExists(c); if(!room||room.status!=="lobby") return res.status(409).json({error:"Impossible de modifier les questions maintenant."});
 const prompt=db.prepare("SELECT id FROM prompts WHERE id=? AND room_code=?").get(req.params.id,c);
 if(!prompt) return res.status(404).json({error:"Question introuvable."});
 db.transaction(()=>{
   db.prepare("DELETE FROM experiences WHERE prompt_id=?").run(req.params.id);
   db.prepare("DELETE FROM prompts WHERE id=? AND room_code=?").run(req.params.id,c);
 })();
 res.json({ok:true});
});
app.post("/api/prompts/:id/format",(req,res)=>{
 const c=(req.body.code||"").toUpperCase(),format=req.body.format;
 if(!req.session.isAdmin||req.session.adminRoom!==c) return res.status(401).json({error:"Accès administrateur requis."});
 const room=roomExists(c); if(!room||room.status!=="lobby") return res.status(409).json({error:"Impossible de modifier les questions maintenant."});
 if(!["yes_no","text","photo"].includes(format)) return res.status(400).json({error:"Format de réponse invalide."});
 const prompt=db.prepare("SELECT answer_type FROM prompts WHERE id=? AND room_code=?").get(req.params.id,c);
 if(!prompt) return res.status(404).json({error:"Question introuvable."});
 if(prompt.answer_type!==format){
   db.transaction(()=>{
     db.prepare("UPDATE prompts SET answer_type=? WHERE id=? AND room_code=?").run(format,req.params.id,c);
     db.prepare("DELETE FROM experiences WHERE prompt_id=?").run(req.params.id);
   })();
 }
 res.json({ok:true});
});
app.post("/api/start",(req,res)=>{
 const c=(req.body.code||"").toUpperCase();
 if(!req.session.isAdmin||req.session.adminRoom!==c) return res.status(401).json({error:"Accès administrateur requis."});
 const room=roomExists(c); if(!room||room.status!=="lobby") return res.status(409).json({error:"Partie déjà lancée."});
 const players=db.prepare("SELECT id FROM players WHERE room_code=?").all(c);
 if(players.length<2) return res.status(400).json({error:"Il faut au moins deux participants."});
 // Each selected prompt needs at least one usable answer and a complete questionnaire.
 const candidates=db.prepare(`SELECT p.id,p.answer_type FROM prompts p
 WHERE p.room_code=? AND (SELECT COUNT(*) FROM experiences e WHERE e.prompt_id=p.id AND e.player_id IN (SELECT id FROM players WHERE room_code=?))=?
 AND EXISTS(SELECT 1 FROM experiences e WHERE e.prompt_id=p.id AND e.yes=1)`).all(c,c,players.length);
 if(!candidates.length) return res.status(400).json({error:"Aucune expérience exploitable. Chaque joueur doit terminer son questionnaire."});
 const selected=candidates.sort(()=>Math.random()-.5).slice(0,Math.min(20,candidates.length));
 const drawTargets=db.prepare(`SELECT e.player_id FROM experiences e
   WHERE e.prompt_id=? AND e.yes=1`);
 const ins=db.prepare("INSERT INTO questions(id,room_code,prompt_id,position,unlocked,target_id) VALUES(?,?,?,?,?,?)");
 const prepared=selected.map(prompt=>{
   if(prompt.answer_type==="yes_no") return {prompt,target:null};
   const targets=drawTargets.all(prompt.id);
   if(!targets.length) return null;
   return {prompt,target:targets[Math.floor(Math.random()*targets.length)].player_id};
 });
 if(prepared.some(question=>!question)) return res.status(400).json({error:"Impossible de tirer une réponse pour une question."});
 db.transaction(()=>prepared.forEach((item,i)=>ins.run(id(),c,item.prompt.id,i+1,i===0?1:0,item.target)))();
 db.prepare("UPDATE rooms SET status='playing' WHERE code=?").run(c);
 res.json({ok:true,count:selected.length});
});
app.post("/api/guess",(req,res)=>{
 const p=playerFor(req); if(!p) return res.status(401).json({error:"Rejoins la partie."});
 const {questionId,targets}=req.body||{};
 const q=db.prepare("SELECT q.*,r.status,p.answer_type FROM questions q JOIN rooms r ON r.code=q.room_code JOIN prompts p ON p.id=q.prompt_id WHERE q.id=? AND q.room_code=?").get(questionId,p.room_code);
 if(!q||q.status!=="playing"||q.revealed) return res.status(409).json({error:"Cette question n'est plus ouverte."});
 const selected=[...new Set(Array.isArray(targets)?targets:[])];
 const valid=db.prepare("SELECT id FROM players WHERE room_code=? AND id=?");
 if(q.answer_type==="yes_no" ? selected.length<1 : selected.length!==1)
   return res.status(400).json({error:q.answer_type==="yes_no"?"Sélectionne au moins une personne.":"Sélectionne une seule personne."});
 if(selected.some(x=>!valid.get(p.room_code,x))) return res.status(400).json({error:"Sélection invalide."});
 db.prepare("DELETE FROM guesses WHERE player_id=? AND question_id=?").run(p.id,q.id);
 const ins=db.prepare("INSERT INTO guesses(player_id,question_id,target_id) VALUES(?,?,?)");
 db.transaction(()=>selected.forEach(t=>ins.run(p.id,q.id,t)))();
 res.json({ok:true});
});
app.post("/api/reveal",(req,res)=>{
 const c=(req.body.code||"").toUpperCase();
 if(!req.session.isAdmin||req.session.adminRoom!==c) return res.status(401).json({error:"Accès administrateur requis."});
 const q=db.prepare("SELECT * FROM questions WHERE room_code=? AND revealed=0 ORDER BY position LIMIT 1").get(c);
 if(!q) return res.status(404).json({error:"Aucune question à révéler."});
 db.prepare("UPDATE questions SET revealed=1 WHERE id=?").run(q.id);
 res.json({ok:true});
});
app.get("/api/drawn-answer/:code/:qid",(req,res)=>{
 const c=req.params.code.toUpperCase(),qid=req.params.qid;
 const player=playerFor(req),isAdmin=!!req.session.isAdmin&&req.session.adminRoom===c;
 if(!isAdmin&&(!player||player.room_code!==c)) return res.status(401).json({error:"Accès à la partie requis."});
 const question=db.prepare(`SELECT p.answer_type FROM questions q JOIN prompts p ON p.id=q.prompt_id
   JOIN rooms r ON r.code=q.room_code WHERE q.id=? AND q.room_code=? AND q.unlocked=1 AND q.revealed=0 AND r.status='playing'`).get(qid,c);
 if(!question) return res.status(404).json({error:"Réponse indisponible."});
 if(question.answer_type==="yes_no") return res.json({answerType:question.answer_type});
 const drawn=db.prepare(`SELECT p.answer_type,e.answer,e.yes FROM questions q
   JOIN rooms r ON r.code=q.room_code JOIN prompts p ON p.id=q.prompt_id
   JOIN experiences e ON e.prompt_id=q.prompt_id AND e.player_id=q.target_id
   WHERE q.id=? AND q.room_code=? AND q.unlocked=1 AND q.revealed=0 AND r.status='playing'`).get(qid,c);
 if(!drawn) return res.status(404).json({error:"Réponse tirée au sort indisponible."});
 res.json({answerType:drawn.answer_type,answer:drawn.answer});
});
app.post("/api/next",(req,res)=>{
 const c=(req.body.code||"").toUpperCase();
 if(!req.session.isAdmin||req.session.adminRoom!==c) return res.status(401).json({error:"Accès administrateur requis."});
 const pending=db.prepare("SELECT id FROM questions WHERE room_code=? AND unlocked=1 AND revealed=0").get(c);
 if(pending) return res.status(409).json({error:"Révèle d'abord la réponse."});
 const next=db.prepare("SELECT id FROM questions WHERE room_code=? AND unlocked=0 ORDER BY position LIMIT 1").get(c);
 if(next){db.prepare("UPDATE questions SET unlocked=1 WHERE id=?").run(next.id);return res.json({finished:false});}
 db.prepare("UPDATE rooms SET status='finished' WHERE code=?").run(c);
 res.json({finished:true});
});
app.get("/api/reveal-data/:code/:qid",(req,res)=>{
 const c=req.params.code.toUpperCase(),qid=req.params.qid;
 const player=playerFor(req),isAdmin=!!req.session.isAdmin&&req.session.adminRoom===c;
 if(!isAdmin&&(!player||player.room_code!==c)) return res.status(401).json({error:"Accès à la partie requis."});
 const q=db.prepare("SELECT q.*,p.text,p.answer_type FROM questions q JOIN prompts p ON p.id=q.prompt_id WHERE q.id=? AND q.room_code=? AND q.revealed=1").get(qid,c);
 if(!q) return res.status(404).json({error:"Résultat indisponible."});
 if(q.answer_type==="yes_no"){
   const yesPlayers=db.prepare(`SELECT p.id,p.name FROM experiences e
     JOIN players p ON p.id=e.player_id WHERE e.prompt_id=? AND e.yes=1 AND p.room_code=? ORDER BY p.name`).all(q.prompt_id,c);
   const yesIds=yesPlayers.map(person=>person.id).sort();
   const players=db.prepare("SELECT id,name FROM players WHERE room_code=? ORDER BY name").all(c);
   const outcomes={correct:[],incorrect:[],pending:[]};
   const getPicks=db.prepare("SELECT target_id FROM guesses WHERE player_id=? AND question_id=?");
   for(const person of players){
     const picks=getPicks.all(person.id,qid).map(row=>row.target_id).sort();
     if(!picks.length){outcomes.pending.push(person.name);continue;}
     if(picks.length===yesIds.length&&picks.every((playerId,index)=>playerId===yesIds[index])) outcomes.correct.push(person.name);
     else outcomes.incorrect.push(person.name);
   }
   return res.json({question:q.text,answerType:q.answer_type,yesPlayers:yesPlayers.map(person=>person.name),outcomes});
 }
 const target=db.prepare("SELECT id,name FROM players WHERE id=? AND room_code=?").get(q.target_id,c);
 if(!target) return res.status(409).json({error:"La personne tirée au sort est indisponible."});
 const players=db.prepare("SELECT id,name FROM players WHERE room_code=? ORDER BY name").all(c);
 const getPick=db.prepare("SELECT target_id FROM guesses WHERE player_id=? AND question_id=? LIMIT 1");
 const outcomes={correct:[],incorrect:[],pending:[]};
 for(const person of players){
   const guess=getPick.get(person.id,qid);
   if(!guess){outcomes.pending.push(person.name);continue;}
   outcomes[guess.target_id===target.id?"correct":"incorrect"].push(person.name);
 }
 res.json({question:q.text,answerType:q.answer_type,target:target.name,outcomes});
});
app.get("/health",(req,res)=>res.json({ok:true}));
app.listen(PORT,()=>console.log("Kahoot server listening on "+PORT));
