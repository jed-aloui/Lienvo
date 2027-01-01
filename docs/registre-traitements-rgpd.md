# Registre des activités de traitement — Lienvo

**Document interne de conformité — version du 1er janvier 2027**

Ce registre est un document de travail à conserver avec les documents de conformité du service. Il ne remplace ni les contrats des prestataires, ni une analyse juridique. Il doit être revu à chaque changement technique ou de prestataire.

## 1. Responsable et périmètre

- Service : Lienvo, application web gratuite d'appairage téléphone/ordinateur, vidéo WebRTC et transfert de fichiers.
- Responsable déclaré dans les pages publiques : Jed Aloui.
- Contact : jed.aloui.developer@gmail.com.
- Hébergement des pages : Vercel.
- Signalisation, Durable Object, STUN/TURN : Cloudflare.
- Personnes concernées : visiteurs du site et personnes utilisant un appareil appairé.
- Aucun compte utilisateur n'est créé par l'application.

**À vérifier avant de considérer le registre final :** identité juridique exacte du responsable, capacité à engager le responsable et coordonnées de contact, conditions d'hébergement réellement acceptées, plans et DPA applicables aux comptes Vercel et Cloudflare, liste à jour des sous-traitants et lieux de traitement.

## 2. Activités de traitement

### A. Appairage et signalisation WebRTC

- Finalité : créer une session temporaire entre le navigateur ordinateur et le navigateur téléphone, puis transmettre les messages de négociation WebRTC.
- Personnes : utilisateurs des deux appareils.
- Données : code aléatoire à six chiffres, rôle de connexion, messages SDP et candidats ICE, état de session, adresses réseau contenues dans les candidats.
- Source : appareils utilisateurs et en-têtes réseau fournis par Cloudflare.
- Base légale : exécution du service demandé (article 6(1)(b) RGPD, sous réserve de validation de l'applicabilité).
- Destinataires : Cloudflare en tant que fournisseur du Worker et Durable Object ; appareil appairé.
- Conservation côté application : code cinq minutes maximum, usage unique ; signalisation traitée en transit, sans stockage applicatif.
- Stockage : Maps et WebSocket en mémoire dans le Durable Object ; pas d'écriture du code dans KV, D1, R2 ou stockage persistant dans le code examiné.
- Sécurité : code à usage unique, expiration, contrôle d'origine, WebSocket sécurisé, chiffrement WebRTC.

### B. Prévention des tentatives abusives

- Finalité : limiter les essais de codes invalides.
- Données : adresse IP source, compteur d'échecs et horodatage d'expiration.
- Base légale : intérêt légitime de sécurité (article 6(1)(f) RGPD), avec mise en balance à documenter.
- Destinataires : Cloudflare (infrastructure) ; usage par le Worker.
- Conservation côté application : fenêtre logique de 60 secondes ; entrée conservée uniquement en mémoire et supprimée lors du contrôle après expiration ou de la destruction de l'instance. Le code n'écrit pas cette donnée dans un stockage persistant.
- Mesure : blocage après huit tentatives invalides dans la fenêtre.

### C. Transport caméra et fichiers

- Finalité : transmettre à la demande de l'utilisateur le flux caméra et les fichiers choisis entre les deux appareils.
- Données : flux vidéo, fichiers et métadonnées réseau nécessaires à WebRTC.
- Base légale : exécution du service demandé.
- Destinataires : appareil appairé ; fournisseurs réseau ; Cloudflare TURN si un relais est nécessaire.
- Conservation côté Lienvo : aucune base ni espace de stockage applicatif pour ces contenus. Le destinataire peut télécharger le fichier sur son propre appareil.
- Transfert : WebRTC chiffre le trafic ; un relais TURN transporte les paquets chiffrés lorsque nécessaire. Les adresses IP et métadonnées réseau restent des données techniques.
- Limite : la connexion directe peut révéler des informations réseau aux appareils appairés.

### D. Préférence d'apparence

- Finalité : mémoriser le choix de thème clair/sombre.
- Données : valeur « light » ou « dark ».
- Base légale : intérêt légitime / préférence intrinsèque à l'interface, sous réserve de l'analyse de l'exemption applicable au stockage local.
- Conservation : jusqu'à l'effacement du stockage local par l'utilisateur ou le navigateur.
- Destinataire : aucun transfert prévu ; valeur conservée sur le terminal.

### E. Hébergement et diffusion du site

- Finalité : fournir les pages statiques et assurer leur distribution, disponibilité et sécurité.
- Données : métadonnées techniques de requête pouvant être traitées par Vercel et son infrastructure.
- Base légale : intérêt légitime à fournir et sécuriser le site, sous réserve de l'analyse contractuelle.
- Destinataire : Vercel et sous-traitants listés par Vercel.
- Conservation : déterminée par Vercel selon les services, le plan, le contrat et les réglages effectifs. Ne pas annoncer une durée non confirmée.
- Contrôle : vérifier les conditions et le DPA réellement applicables au plan du compte.

## 3. Prestataires et transferts

### Cloudflare
Services utilisés : Workers, Durable Objects, STUN/TURN (Cloudflare Realtime). Le Worker Lienvo a été vérifié le 1er janvier 2027 : journaux Workers Logs désactivés, traces désactivées. Cette vérification ne couvre pas tous les journaux de sécurité, métadonnées réseau ou traitements indépendants de Cloudflare.

Documents à conserver : contrat/conditions de compte, DPA applicable, liste des sous-traitants, documentation sur les transferts, paramètres de localisation des métadonnées et réglages de logs.

### Vercel
Service utilisé : hébergement et diffusion des pages statiques. Le projet est relié au dépôt GitHub jed-aloui/Lienvo.

Documents à conserver : conditions du plan effectivement utilisé, politique de confidentialité, DPA si applicable, liste des sous-traitants, lieux de traitement et durées de conservation pertinentes. Le DPA public Vercel indique un périmètre contractuel lié à certains plans ; vérifier l'offre réelle au lieu de présumer son applicabilité.

### Transferts hors EEE
Cloudflare, Inc. et Vercel, Inc. sont établies aux États-Unis et peuvent faire traiter des données dans différents pays selon les services et sous-traitants. Vérifier pour chaque prestataire le mécanisme de transfert effectivement applicable (décision d'adéquation, clauses contractuelles types ou autre mécanisme valide), les mesures complémentaires et les lieux d'accès. Conserver les preuves contractuelles et l'évaluation correspondante.

## 4. Sécurité technique et organisationnelle

- HTTPS pour les pages ; WSS pour la signalisation.
- WebRTC pour le transport pair-à-pair ; trafic chiffré.
- Codes à usage unique, six chiffres, expiration cinq minutes.
- Limitation des tentatives invalides par IP.
- Contrôle d'origine sur le Worker.
- Permissions navigateur pour la caméra ; microphone non demandé.
- Aucun compte applicatif et aucun stockage applicatif de vidéos/fichiers.
- Journaux Workers Logs et traces désactivés lors du contrôle du 1er janvier 2027.
- Secrets TURN conservés dans les paramètres Cloudflare, pas dans le dépôt Git.
- Pas de journalisation applicative du contenu des messages.

## 5. Droits des personnes et demandes

Canal : jed.aloui.developer@gmail.com.

Procédure à documenter : enregistrer la date de réception, qualifier la demande, rechercher uniquement les données identifiables disponibles, répondre dans le délai RGPD (en principe un mois), vérifier l'identité uniquement si un doute raisonnable le justifie, conserver la preuve de réponse sans garder inutilement les données du demandeur. Indiquer la possibilité de saisir la CNIL.

Limite opérationnelle : en l'absence de compte et de stockage de session, il peut être impossible de retrouver une session passée si aucun identifiant technique pertinent n'est encore disponible.

## 6. Incidents et violations

Prévoir un canal interne de signalement, un registre des incidents, une évaluation du risque pour les personnes, une procédure de notification à la CNIL dans les 72 heures lorsque l'article 33 RGPD l'exige, et une information des personnes lorsque l'article 34 l'exige. Coordonner les incidents avec Cloudflare et Vercel selon leurs procédures contractuelles.

## 7. Actions restant à réaliser — ne pas considérer le dossier clos

- [ ] Confirmer l'identité et la qualité juridique du responsable du traitement et l'exactitude des mentions légales.
- [ ] Vérifier le plan Vercel et les conditions/DPA applicables ; relever les durées réelles de conservation des données de compte et métadonnées.
- [ ] Vérifier le plan Cloudflare, les documents contractuels, les sous-traitants, les lieux d'accès et les mécanismes de transfert applicables.
- [ ] Vérifier les journaux de sécurité/edge autres que Workers Logs et confirmer leurs durées et paramètres.
- [ ] Vérifier sur le site en production, sur ordinateur et mobile, les cookies, localStorage, requêtes tierces et en-têtes de sécurité.
- [ ] Confirmer que le traitement des adresses IP et la durée de la fenêtre anti-abus sont proportionnés et documentés.
- [ ] Mettre en place une procédure de réponse aux demandes RGPD et de gestion des violations.
- [ ] Revoir ce registre à chaque changement de code, d'hébergeur, de TURN ou de fonctionnalité.

## 8. Références officielles

- CNIL — [Les premières étapes RGPD](https://www.cnil.fr/fr/passer-laction/rgpd-les-premieres-etapes)
- CNIL — [Registre des activités de traitement](https://www.cnil.fr/fr/RGPD-le-registre-des-activites-de-traitement)
- CNIL — [Durées de conservation](https://www.cnil.fr/fr/passer-laction/les-durees-de-conservation-des-donnees)
- CNIL — [Cookies et autres traceurs](https://www.cnil.fr/fr/cookies-et-autres-traceurs/que-dit-la-loi)
- Cloudflare — [RGPD](https://www.cloudflare.com/trust-hub/gdpr/)
- Vercel — [Politique de confidentialité](https://vercel.com/legal/privacy-policy) · [DPA](https://vercel.com/legal/dpa)
