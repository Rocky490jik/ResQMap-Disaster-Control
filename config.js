const nerConfigRoot = typeof window !== "undefined" ? window : self;

const isLocal = location.hostname === "localhost" || location.hostname === "127.0.0.1";

nerConfigRoot.NER_APP_CONFIG = {
  apiBaseUrl: isLocal ? "http://127.0.0.1:8000" : location.origin,
  defaultLocation: {
    name: "Aizawl",
    lat: 23.7271,
    lon: 92.7176
  }
};

nerConfigRoot.NER_FIREBASE_CONFIG = {
  apiKey: "AIzaSyDM3lpIiA3ZODEK8jql7uQHZ6ncEmjDbvQ",
    authDomain: "ner-logistics-college-demo.firebaseapp.com",
    projectId: "ner-logistics-college-demo",
    storageBucket: "ner-logistics-college-demo.firebasestorage.app",
    messagingSenderId: "602399944316",
    appId: "1:602399944316:web:6bc459f319251da50fa3f9",
    measurementId: "G-JV9ZC2YBBB"
};

nerConfigRoot.NER_FIREBASE_VAPID_KEY = "BGg4GvFy1KMDfI-k_gpI5dhmd7tL9bLitRFFOMDMV05OvwNNKtbN2nSmyjZpq2hIfhkE0TjBcy5zOu8DoDZEVqw";

if (typeof self !== "undefined") {
  self.NER_FIREBASE_CONFIG = nerConfigRoot.NER_FIREBASE_CONFIG;
  self.NER_FIREBASE_VAPID_KEY = nerConfigRoot.NER_FIREBASE_VAPID_KEY;
}
