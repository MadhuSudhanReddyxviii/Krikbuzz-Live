import { scryptSync,randomBytes,randomUUID,createHash,timingSafeEqual } from 'node:crypto';
export const hashToken = token => createHash('sha256').update(token).digest('hex');
export function passwordHash(password) {
  const salt=randomBytes(16).toString('hex');
  return salt+':'+scryptSync(password,salt,64).toString('hex');
}
export function verifyPassword(password,hash) {
  const [salt,key]=hash.split(':');
  const candidate=scryptSync(password,salt,64);
  return timingSafeEqual(candidate,Buffer.from(key,'hex'));
}
export function publicUser(row) {return {id:row.id,email:row.email,name:row.name,role:row.role};}
export function createUser(db,{email,password,name},role='fan') {
  const row={id:randomUUID(),email:email.trim().toLowerCase(),name:name.trim(),password_hash:passwordHash(password),role};
  db.prepare('INSERT INTO users(id,email,name,password_hash,role,created_at) VALUES(?,?,?,?,?,?)')
    .run(row.id,row.email,row.name,row.password_hash,role,Date.now());
  return row;
}
export function issueToken(db,user) {
  const token=randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hashToken(token),user.id,Date.now()+7*86400000);
  return {token,user:publicUser(user)};
}
export function authenticate(db,header) {
  if(typeof header!=='string'||!header.startsWith('Bearer ')) return null;
  return db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?')
    .get(hashToken(header.slice(7)),Date.now())||null;
}
