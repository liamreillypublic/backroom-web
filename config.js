// Where Backroom's section of the cloud lives. The key is the project's public key: it is
// meant to be shipped, and on its own opens nothing of Backroom's. Each phone proves itself
// with its own secret, which is made on the phone when it joins and kept on the phone.
export const CLOUD = {
  baseUrl: 'https://gpuxrnltqoizxkpeuapb.supabase.co',
  publicKey: 'sb_publishable_KChoj9tm56NciRVr0GOT0A__vly9XgC',
};
