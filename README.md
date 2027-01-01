# Flore Solaris pour Home Assistant

[Site officiel Flore Solaris](https://tracker.marcosoleil.fr)

Une carte 3D pour suivre un traqueur solaire Flore Solaris ou un modèle déjà relié à Home Assistant. Elle affiche la position du panneau, celle du soleil, l’ombre au sol, les fins de course et les mesures disponibles.

![Carte Flore Solaris de jour avec deux jauges et les prévisions](https://raw.githubusercontent.com/marco-soleil/flore-solaris-ha/main/docs/images/flore-solaris-tableau.png)

*Capture dans Home Assistant avec des valeurs de démonstration.*

<!-- ha-marketplace:exclude-start -->

## Installation
[Ouvrir Flore Solaris dans Home Assistant](https://my.home-assistant.io/redirect/marketplace_repository/?owner=marco-soleil&repository=flore-solaris-ha&category=integration)

1. Dans Home Assistant, ouvre **Paramètres → Marketplace → Ajouter depuis un lien** et colle l’adresse GitHub de ce dépôt.
2. Ouvre **Flore Solaris** dans le Marketplace et sélectionne **Installer**.
<!-- ha-marketplace:exclude-end -->

## Configuration

Dans **Configurer Flore Solaris**, choisis la source des prévisions, puis séparément la source et l’emplacement de la vitesse, de la direction et du maximum du vent. La rafale prévue par la météo est distinguée du maximum mesuré par le traqueur. Choisis aussi la source de température, humidité et pression et les interrupteurs MQTT **ModeAuto** et **Pos_Securite** du traqueur. Les commandes apparaissent à droite de « Détails du traqueur » lorsque ces interrupteurs sont sélectionnés. Le cartouche du vent n’affiche pas le nom de sa source ; si une mesure sélectionnée est absente, la direction et le maximum correspondants sont masqués.


1. Configure l’intégration. Sélectionne une adresse IP proposée ou saisis l’adresse du traqueur. Renseigne le mot de passe web d’un Flore Solaris si son interface est protégée. Pour une autre adresse, choisis **Continuer avec les mesures Home Assistant** si cette option est proposée.
2. Ouvre **Flore Solaris** dans le menu latéral pour afficher la page 3D. Si plusieurs traqueurs sont connectés, sélectionne celui que tu veux afficher en haut de la page.

### Ajouter la carte à un tableau existant

Ouvre **Flore Solaris** dans le menu latéral après la première configuration. Dans le tableau de bord de ton choix, clique sur le crayon, puis sur **Ajouter une carte → Par carte**. Recherche **Flore Solaris**, sélectionne **Flore Solaris 3D**, choisis le traqueur et clique sur **Enregistrer**.

### Personnaliser les mesures

Dans l’éditeur de la carte, clique sur **Ajouter une mesure**. Sélectionne une entité dans la liste par appareil ou recherche-la par son nom. Choisis l’affichage dans une vignette du paysage, en ligne ou en colonne dans le bandeau. La grille **Position** détermine son emplacement. Tu peux ajouter une mesure à une vignette existante ou créer une nouvelle vignette. Les mesures d’une même vignette se déplacent ensemble. Les réglages sont enregistrés avec chaque carte. Dans le même éditeur, tu peux nommer le traqueur et choisir de 1 à 9 panneaux, en portrait ou en paysage, ainsi que régler la couleur de la structure.

Si l’IP a été ajoutée pour utiliser les mesures Home Assistant, la carte affiche les mesures que tu sélectionnes. Pour animer le panneau, ouvre **Position du panneau**, choisis les sources d’azimut et d’inclinaison et indique la mécanique.

### Configuration avancée par entités

Sélectionne les entités Home Assistant qui donnent l’azimut et l’inclinaison réels des panneaux. Elles peuvent venir de MQTT, d’ESPHome, de Modbus ou de toute autre intégration. Choisis si le capteur indique 0° panneau à plat ou à la verticale. Une course exprimée en pourcentage doit d’abord être convertie en angle avec une entité étalonnée.

Le vent, la température, l’humidité, la tension, les fins de course et les états de fonctionnement sont facultatifs. Par défaut, la position du soleil provient de l’entité `sun.sun`. Le formulaire **Reconfigurer** permet de modifier les entités sélectionnées.

### Affichage

Fais glisser la scène pour tourner autour du traqueur. L’icône de caméra ouvre les vues **Face** et **Dos** et le réglage de la hauteur. La flèche verte de la boussole indique la direction des panneaux et le point orange indique celle du soleil.

Le ciel et l’éclairage du paysage suivent la hauteur du soleil. La position de la Lune est estimée à partir du lieu configuré dans Home Assistant et de l’heure du navigateur.

La météo du traqueur réunit le vent et les mesures de température, d’humidité et de pression de ses capteurs. Place ce bloc dans le paysage ou dans le bandeau sous la scène, depuis **Détails du traqueur → Mesures météo du traqueur**. Clique sur la vitesse pour changer d’unité.

La météo et les prévisions de Home Assistant ou d’Open-Meteo s’affichent ensemble dans leur propre bloc. Ces conditions animent le ciel de la scène. Sans entité météo, Open-Meteo utilise le lieu configuré dans HA. Un clic sur les prévisions alterne entre six heures, six demi-journées et six jours. Les pictogrammes horaires suivent le jour et la nuit. Le navigateur mémorise la période.

![Carte Flore Solaris de nuit sur téléphone avec un cartouche compact](https://raw.githubusercontent.com/marco-soleil/flore-solaris-ha/main/docs/images/flore-solaris-mobile.png)

*Format téléphone et scène de nuit, avec des valeurs de démonstration.*

Dans **Paramètres → Appareils et services → Flore Solaris**, ouvre les options du traqueur, rubrique **Puissance et énergie**. Renseigne la puissance crête en Wc pour régler la jauge. Le JSY fournit par défaut les W et les kWh du jour du canal 1. Tu peux choisir le canal 2 ou afficher les deux, avec les noms définis sur le traqueur. Dans **Affichage des deux canaux**, choisis deux jauges ou un total. En format XS, les canaux séparés partagent un cartouche compact.

Pour un Shelly, un micro-onduleur ou un traqueur tiers, sélectionne les capteurs de puissance et d’énergie cumulée. Le cumul depuis le lever du soleil est calculé d’après l’historique des compteurs et le lieu configuré dans Home Assistant. Si l’index au lever manque, la carte affiche un tiret pour les kWh. Configure les capteurs d’un deuxième circuit dans **Deuxième circuit**. Les deux circuits peuvent être affichés séparément ou additionnés. Pour les capteurs HA, **Nom du total** permet de remplacer « Total c1+c2 ». Les W sont affichés sans décimale et les kWh avec une décimale.

Sur un Flore Solaris sans JSY avec le firmware 10.7.59 ou plus récent, la source **Automatique** ou **Entités Home Assistant** et les capteurs de puissance du premier circuit permettent aussi d'envoyer ces W au film du traqueur. Home Assistant publie la somme entière sur `<nom MQTT du traqueur>/PuissanceW`, avec conservation du dernier message. Le traqueur et Home Assistant doivent utiliser le même courtier MQTT. Le message revient à 0 W quand l'intégration est déchargée ; le firmware remet aussi les W à zéro quand HA passe hors ligne.

Dans la page **Flore Solaris**, un administrateur peut choisir **Importer la configuration ESP** et sélectionner le fichier `.txt` exporté par son traqueur, sans identifiants réseau ni mots de passe. L'intégration vérifie le fichier et l'ID ESP, puis associe cet ID au sujet d'état annoncé par l'autodiscovery MQTT. Une fois le fichier importé, le direct de la carte utilise les messages MQTT au lieu des chemins HTTP du traqueur. Règle **MQTTRepet à moins de 30 s** dans les réglages MQTT de l'ESP. La configuration peut aussi être importée dans l'éditeur de la carte.

Avec la configuration ESP importée, **Rejouer la journée** utilise les points envoyés par le traqueur sur MQTT, comme le film du traqueur : courbe de lumière, positions, W, ombre et journal, y compris les points rattrapés après une coupure. Les heures des points sont calculées comme sur le traqueur, avec la latitude, la longitude et l'altitude du fichier. Un jour sans ces points, le film utilise l'historique de Home Assistant.

Le Replay a le même aspect que celui du traqueur : heure, boussole, vent et production dans le paysage, puis sous la 3D les jours, l'éclair (canaux affichés), la caméra (Face, 0, Dos, ↓, ↑) et le grand écran (Large, Plein écran). Les jours vont d'Aujourd'hui à « Il y a 9 jours » ; si la ligne est trop courte, ils passent dans une liste. « Tout voir » déplie le journal.

La carte en direct est le film du traqueur : la 3D, puis les jours (Aujourd'hui, Hier, Avant-hier et « Plus… » ; une liste sur téléphone), la piste de la journée qui avance toute seule, le bilan, les détails du traqueur et le journal. Sur la piste, la ligne rouge en tirets est le seuil de lumière du mode nuage ; les hachures en bas marquent « À plat ». La direction du vent vient toujours de la météo locale (entité météo de HA ou Open-Meteo) : le traqueur ne la donne pas.

**Archives du Replay** (avec la configuration ESP importée) : chaque nuit, l'intégration garde la journée de la veille dans un petit fichier (environ 5 Ko, météo comprise), hors de la base de données de Home Assistant. La durée se règle dans les options de l'intégration, rubrique **Replay** : un curseur de 1 mois à 10 ans. L'écran suivant montre la place prise et sa part de la place libre, avec une alerte si le disque a moins de 1 Go libre. Dans le Replay, « Plus… » (« Autre jour… » sur téléphone) ouvre un calendrier des jours gardés.

Dans les options du traqueur, la section **Envoi au site « En live chez Marcos »** (désactivée par défaut, visible avec la configuration ESP importée) envoie chaque message MQTT du traqueur au site, avec l'ID de l'ESP et l'heure de réception. Renseigne l'**Adresse de réception** en https:// et la **Clé secrète**. Si le site ne répond pas, Home Assistant garde les points, bilans et lignes du journal et les renvoie dans l'ordre. Un message refusé par le site est abandonné, l'envoi continue avec le suivant.

Sous **Détails du traqueur → Afficher les cartouches**, coche les blocs à afficher dans la scène. La case **Production** masque ou réaffiche les jauges, y compris si elles ont été déplacées sous le paysage faute de place. Ce choix est mémorisé par le navigateur pour chaque traqueur.

Dans **Détails du traqueur → Position de la production**, utilise la grille à neuf cases pour placer les deux cartouches séparément ou déplacer le total. La carte écarte les jauges des commandes et des vignettes existantes. Sur une carte XS, les deux canaux utilisent la case du premier canal.

Sur une carte XS, quand **Production** est affichée, la commande caméra se place au-dessus des horaires solaires, alignée à droite. Quand **Production** est masquée, elle revient à gauche des horaires sur la même ligne. Son carré visible est aligné en bas avec les horaires, tandis que sa zone tactile reste de 44 px.

Le dernier traqueur choisi dans la page Flore Solaris est mémorisé par le navigateur. En mouvement, chaque vérin actif porte un témoin turquoise. Quand le traqueur signale une production faible, le repère orange apparaît au-dessus de la jauge et le message complet reste dans les infos sous la scène.

En suivi d’azimut à plat, la carte affiche la mesure et le seuil du mode nuage dans l’unité utilisée par le traqueur. Sur une carte étroite, le libellé **Seuil** garde les deux mesures sur une ligne.

Le bandeau reprend le message et la couleur de l’ESP. La nuit, un voile atténue la carte et un peu plus le bandeau. Les détails gardent leur luminosité. **Détails du traqueur** affiche les angles, les horaires solaires et les mesures disponibles. Sa dernière ligne donne la version de la carte, le lien du site officiel et l’IP du traqueur. Un défaut Hall repère les butées de l’axe concerné. Si une alerte concerne le coffret, son voyant s’allume et la caméra se tourne vers lui. Le symbole Wi-Fi se barre si la liaison au traqueur est interrompue.

La scène affiche les mécaniques à axes séparés et à axes combinés de type Eco-Worthy. La boussole indique l’azimut et l’élévation du traqueur ; sur une carte étroite, le mot « Cap » est masqué pour conserver la taille des chiffres et la largeur du cartouche. Les axes combinés acceptent une inclinaison jusqu’à 180°. En cas de perte des données, la carte indique le temps écoulé depuis la dernière position reçue. Le rendu utilise WebGL.

Dans l’éditeur de la carte, **Paysage → Relief IGN** affiche le relief autour d’un traqueur Flore Solaris dont les coordonnées sont configurées. Pour la page Flore Solaris du menu latéral, ouvre **Configurer Flore Solaris → Paysage de la page Flore Solaris** sur le traqueur concerné. La rubrique **Panneaux et structure de la page Flore Solaris** permet aussi de choisir de 1 à 9 panneaux, leur orientation et la couleur de la structure. La végétation stylisée et une distance visuelle de 60 % sont proposées au départ ; les deux réglages peuvent être changés. Le choix du relief IGN transmet les coordonnées exactes du traqueur au service altimétrique public de l’IGN lors du premier chargement. Home Assistant garde ensuite le relief en mémoire jusqu’au prochain redémarrage. Le paysage simulé reste le choix par défaut.

L’intégration lit un Flore Solaris par HTTP sur le réseau local et les autres modèles via leurs entités existantes dans Home Assistant.

### Revoir le suivi

Dans **Détails du traqueur**, ouvre **Revoir le suivi**. Le lecteur est en lecture seule : choisis un des dix derniers jours, touche la piste pour te placer à une heure, puis utilise lecture/pause, les trois vitesses ou **Direct** pour revenir à la carte en temps réel. La piste montre les positions, la lumière quand elle existe, les périodes sans relevé, les changements d’état et les alertes conservées par le traqueur.

Pour un Flore Solaris récent, le lecteur privilégie les relevés détaillés gardés dans l’ESP pour le jour courant, la veille et l’avant-veille tant que sa configuration n'a pas été importée. Après import, le rejeu rebâtit les relevés du traqueur à partir des messages MQTT enregistrés par Home Assistant, sans interroger l'ESP. Les journées antérieures à l'import ou supprimées par la rétention de l'enregistreur HA ne peuvent pas être reconstituées. La puissance et les kWh du rejeu proviennent des relevés réellement enregistrés ; le film n’estime pas une production à partir de la lumière.

Quand une entité météo HA est choisie explicitement comme source des prévisions, son état conservé avec les relevés anime le ciel du rejeu. Sinon, le navigateur demande les données météo historiques par quarts d’heure à Open-Meteo lors de l’ouverture du lecteur, comme le film de l’ESP. Les coordonnées sont arrondies à 0,05° pour cette demande. Si le service est indisponible, le lecteur conserve les relevés du traqueur sans inventer de météo passée.
