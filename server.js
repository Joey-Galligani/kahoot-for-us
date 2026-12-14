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
 position INTEGER NOT NULL, revealed INTEGER NOT NULL DEFAULT 0, unlocked INTEGER NOT NULL DEFAULT 0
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
app.use(express.json({limit:"5mb"}));
app.set("trust proxy",1);
app.use(session({
  secret: process.env.SESSION_SECRET || "replace-this-session-secret",
  resave:false, saveUninitialized:false,
  cookie:{httpOnly:true, sameSite:"lax", secure:process.env.NODE_ENV==="production", maxAge: 1000*60*60*12}
}));
app.use(express.static(path.join(__dirname,"public")));

const library = [
" a déjà dormi dehors"," a déjà raté un avion ou un train"," a déjà fait croire qu'il/elle était malade pour éviter quelque chose",
" a déjà embrassé quelqu'un rencontré le soir même"," a déjà envoyé un message à la mauvaise personne",
" a déjà eu un fou rire dans un moment inapproprié"," a déjà menti sur son âge"," a déjà été viré(e) d'un endroit",
" a déjà fait une rencontre improbable en vacances"," a déjà oublié l'anniversaire d'un proche",
" a déjà eu un crush sur le/la partenaire d'un(e) ami(e)"," a déjà fait du topless ou du naturisme",
" a déjà fini une soirée sans se souvenir de la fin"," a déjà chanté au karaoké devant des inconnus",
" a déjà eu une aventure avec un collègue"," a déjà stalké un ex sur les réseaux",
" a déjà envoyé une photo très gênante"," a déjà fait semblant de connaître une célébrité",
" a déjà voyagé seul(e)"," a déjà passé une nuit en garde à vue ou au commissariat",
" a déjà cassé quelque chose chez quelqu'un sans le dire"," a déjà eu un date catastrophique",
" a déjà fait croire qu'il/elle maîtrisait une langue étrangère"," a déjà dormi chez une personne rencontrée le soir même",
" a déjà menti pour obtenir un numéro"," a déjà fait une déclaration d'amour"," a déjà été amoureux/se de deux personnes en même temps",
" a déjà embrassé deux personnes dans la même soirée"," a déjà eu une relation secrète",
" a déjà fait une grosse dépense sur un coup de tête"," a déjà perdu son téléphone en soirée",
" a déjà fini dans une soirée sans connaître personne"," a déjà pris un bain de minuit",
" a déjà été tatoué(e) ou percé(e) sur un coup de tête"," a déjà fait une mauvaise blague qui a mal tourné",
" a déjà été infidèle ou complice d'une infidélité"," a déjà eu un fou rire incontrôlable en public",
" a déjà fait du stop"," a déjà menti à ses parents sur sa destination",
" a déjà eu une expérience paranormale"," a déjà fait une rencontre via une application",
" a déjà été amoureux/se d'un professeur ou d'un supérieur"," a déjà eu un surnom très embarrassant",
" a déjà chanté à tue-tête en voiture"," a déjà pleuré devant un film d'animation",
" a déjà fait une nuit blanche pour faire la fête"," a déjà fait croire qu'il/elle était occupé(e) pour ne pas sortir",
" a déjà eu un date avec une personne beaucoup plus âgée"," a déjà embrassé un(e) inconnu(e) en soirée",
" a déjà fait une folie capillaire"," a déjà eu une honte monumentale en public"
].map(s=>s.trim());

function id(){return crypto.randomBytes(12).toString("hex")}
function code(){return crypto.randomBytes(3).toString("hex").toUpperCase()}
function roomExists(c){return db.prepare("SELECT * FROM rooms WHERE code=?").get(c)}
function playerFor(req){return req.session.playerId ? db.prepare("SELECT * FROM players WHERE id=?").get(req.session.playerId) : null}
function adminOK(req){return req.session.adminRoom && req.session.adminRoom===req.body.code}
function roomState(code){
 const room=roomExists(code); if(!room) return null;
 const players=db.prepare("SELECT id,name,is_admin FROM players WHERE room_code=? ORDER BY joined_at").all(code);
 const prompts=db.prepare("SELECT * FROM prompts WHERE room_code=? ORDER BY rowid").all(code);
 const me= null;
 const questions=db.prepare(`SELECT q.id,q.position,q.revealed,q.unlocked,p.text AS prompt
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
 if(active && own){
   const all=db.prepare("SELECT player_id,yes FROM experiences WHERE prompt_id=?").all(db.prepare("SELECT prompt_id FROM questions WHERE id=?").get(active.id).prompt_id);
   questionDetails={id:active.id,position:active.position,prompt:active.prompt,submitted:!!db.prepare("SELECT 1 FROM guesses WHERE player_id=? AND question_id=? LIMIT 1").get(own.id,active.id),options:state.players.map(p=>({id:p.id,name:p.name})),total:state.questions.length};
 }
 let scores=[];
 if(own && revealed.length){
   scores=db.prepare(`SELECT p.id,p.name,
   (SELECT COUNT(*) FROM guesses g JOIN questions q ON q.id=g.question_id
     JOIN experiences e ON e.player_id=g.target_id AND e.prompt_id=q.prompt_id
     WHERE g.player_id=p.id AND q.room_code=? AND q.revealed=1 AND e.yes=1) AS hits,
   (SELECT COUNT(*) FROM guesses g JOIN questions q ON q.id=g.question_id
     WHERE g.player_id=p.id AND q.room_code=? AND q.revealed=1) AS picks
   FROM players p WHERE p.room_code=?`).all(c,c,c);
   // Exact set-based score, computed question by question
   scores.forEach(s=>s.score=0);
   for(const q of revealed){
     const pidPrompt=db.prepare("SELECT prompt_id FROM questions WHERE id=?").get(q.id).prompt_id;
     const truth=db.prepare("SELECT player_id FROM experiences WHERE prompt_id=? AND yes=1").all(pidPrompt).map(x=>x.player_id);
     for(const s of scores){
       const picks=db.prepare("SELECT target_id FROM guesses WHERE player_id=? AND question_id=?").all(s.id,q.id).map(x=>x.target_id);
       const union=new Set([...truth,...picks]).size;
       const inter=picks.filter(x=>truth.includes(x)).length;
       if(union) s.score+=Math.round(1000*inter/union);
     }
   }
   scores.sort((a,b)=>b.score-a.score);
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
 const text=(req.body.text||"").trim().replace(/\s+/g," ").slice(0,140);
 if(text.length<5) return res.status(400).json({error:"Question trop courte."});
 const clean=text.replace(/^(qui\s+)?(a déjà|a deja)\s+/i,"a déjà ");
 const pid=id(); db.prepare("INSERT INTO prompts(id,room_code,text,source) VALUES(?,?,?,'custom')").run(pid,c,clean);
 res.json({id:pid,text:clean});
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
 // Only prompts with at least one yes, and answered by every joined player
 const candidates=db.prepare(`SELECT p.id FROM prompts p
 WHERE p.room_code=? AND (SELECT COUNT(*) FROM experiences e WHERE e.prompt_id=p.id AND e.player_id IN (SELECT id FROM players WHERE room_code=?))=?
 AND EXISTS(SELECT 1 FROM experiences e WHERE e.prompt_id=p.id AND e.yes=1)`).all(c,c,players.length);
 if(!candidates.length) return res.status(400).json({error:"Aucune expérience exploitable. Chaque joueur doit terminer son questionnaire."});
 const selected=candidates.sort(()=>Math.random()-.5).slice(0,Math.min(20,candidates.length));
 const ins=db.prepare("INSERT INTO questions(id,room_code,prompt_id,position,unlocked) VALUES(?,?,?,?,?)");
 db.transaction(()=>selected.forEach((x,i)=>ins.run(id(),c,x.id,i+1,i===0?1:0)))();
 db.prepare("UPDATE rooms SET status='playing' WHERE code=?").run(c);
 res.json({ok:true,count:selected.length});
});
app.post("/api/guess",(req,res)=>{
 const p=playerFor(req); if(!p) return res.status(401).json({error:"Rejoins la partie."});
 const {questionId,targets}=req.body||{};
 const q=db.prepare("SELECT q.*,r.status FROM questions q JOIN rooms r ON r.code=q.room_code WHERE q.id=? AND q.room_code=?").get(questionId,p.room_code);
 if(!q||q.status!=="playing"||q.revealed) return res.status(409).json({error:"Cette question n'est plus ouverte."});
 const selected=[...new Set(Array.isArray(targets)?targets:[])];
 const valid=db.prepare("SELECT id FROM players WHERE room_code=? AND id=?");
 if(!selected.length) return res.status(400).json({error:"Sélectionne au moins une personne."});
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
 const truth=db.prepare("SELECT p.id,p.name,e.answer,prompt.answer_type FROM experiences e JOIN players p ON p.id=e.player_id JOIN prompts prompt ON prompt.id=e.prompt_id WHERE e.prompt_id=? AND e.yes=1").all(q.prompt_id);
 const result={question:q.text,answer_type:q.answer_type,truth};
 if(isAdmin) result.guesses=db.prepare("SELECT g.player_id,g.target_id,p.name AS voter,t.name AS chosen FROM guesses g JOIN players p ON p.id=g.player_id JOIN players t ON t.id=g.target_id WHERE g.question_id=?").all(qid);
 res.json(result);
});
app.get("/health",(req,res)=>res.json({ok:true}));
app.listen(PORT,()=>console.log("Kahoot server listening on "+PORT));
