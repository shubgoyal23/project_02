import { applicationDefault, cert, getApps, initializeApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";

let app: App | undefined;
let db: Firestore | undefined;

const credential = () => {
   // The emulator accepts any request, so no credentials are needed locally.
   if (process.env.FIRESTORE_EMULATOR_HOST) return undefined;
   const json = process.env.FIREBASE_SERVICE_ACCOUNT;
   if (json) return cert(JSON.parse(json) as Record<string, string>);
   return applicationDefault();
};

const connectFirestore = (): Firestore => {
   if (db) return db;
   const projectId = process.env.FIREBASE_PROJECT_ID;
   const cred = credential();
   app =
      getApps()[0] ??
      initializeApp({
         ...(projectId ? { projectId } : {}),
         ...(cred ? { credential: cred } : {}),
      });
   db = getFirestore(app);
   db.settings({ ignoreUndefinedProperties: true });
   console.log(
      "firestore ready:",
      process.env.FIRESTORE_EMULATOR_HOST ? `emulator ${process.env.FIRESTORE_EMULATOR_HOST}` : projectId
   );
   return db;
};

const firestore = (): Firestore => {
   if (!db) throw new Error("Firestore used before connectFirestore()");
   return db;
};

export { connectFirestore, firestore };
