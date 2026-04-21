/**
 * Import function triggers from their respective submodules:
 *
 * const {onCall} = require("firebase-functions/v2/https");
 * const {onDocumentWritten} = require("firebase-functions/v2/firestore");
 *
 * See a full list of supported triggers at https://firebase.google.com/docs/functions
 */

const {setGlobalOptions} = require("firebase-functions");
const {onRequest} = require("firebase-functions/https");
const logger = require("firebase-functions/logger");
const functions = require("firebase-functions");

setGlobalOptions({ maxInstances: 10 });

exports.loginHotspot = functions.https.onRequest((req, res) => {
  const username = "googleuser";
  const password = "12345";

  const mikrotikUrl =
    "http://192.168.130.254/login?username=" +
    username +
    "&password=" +
    password;

  res.redirect(mikrotikUrl);
});