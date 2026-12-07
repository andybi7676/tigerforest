import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";

export function connectAuth(config, onChange) {
  const auth = getAuth(initializeApp(config.firebase));
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  onAuthStateChanged(auth, onChange);
  return {
    signIn: () => signInWithPopup(auth, provider),
    signOut: () => signOut(auth),
    token: () => auth.currentUser?.getIdToken()
  };
}
