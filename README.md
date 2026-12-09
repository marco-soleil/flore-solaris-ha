# Flore Solaris pour Home Assistant

Une carte 3D pour suivre un traqueur solaire Flore Solaris ou un modèle déjà relié à Home Assistant. Elle affiche la position du panneau, celle du soleil, l’ombre au sol, les fins de course et les mesures disponibles.

## Installation

<!-- ha-marketplace:exclude-start -->
[Ouvrir Flore Solaris dans Home Assistant](https://my.home-assistant.io/redirect/marketplace_repository/?owner=marco-soleil&repository=flore-solaris-ha&category=integration)

1. Dans Home Assistant, ouvre **Paramètres → Marketplace → Ajouter depuis un lien** et colle l’adresse GitHub de ce dépôt.
2. Ouvre **Flore Solaris** dans le Marketplace et sélectionne **Installer**.
<!-- ha-marketplace:exclude-end -->

## Configuration

1. Configure l’intégration. Pour un Flore Solaris, sélectionne l’appareil détecté ou saisis son adresse locale. Renseigne son mot de passe web si son interface est protégée. Pour un autre modèle, choisis **Autre traqueur**.
2. Ouvre **Flore Solaris** dans le menu latéral pour afficher la page 3D. Si plusieurs traqueurs sont connectés, sélectionne celui que tu veux afficher en haut de la page.

La carte **Flore Solaris** peut aussi être ajoutée à un tableau de bord existant.

### Autre traqueur

Sélectionne les entités Home Assistant qui donnent l’azimut et l’inclinaison réels des panneaux. Elles peuvent venir de MQTT, d’ESPHome, de Modbus ou de toute autre intégration. Choisis si le capteur indique 0° panneau à plat ou à la verticale. Une course exprimée en pourcentage doit d’abord être convertie en angle avec une entité étalonnée.

Le vent, la température, l’humidité, la tension, les fins de course et les états de fonctionnement sont facultatifs. Par défaut, la position du soleil provient de l’entité `sun.sun`. Le formulaire **Reconfigurer** permet de modifier les entités sélectionnées.

### Affichage

Fais glisser la scène pour tourner autour du traqueur. Les boutons **Face panneaux** et **Dos panneaux** alignent la caméra sur sa position. La flèche verte de la boussole indique la direction des panneaux et le point orange indique celle du soleil.

Le ciel et l’éclairage du paysage suivent la hauteur du soleil. La position de la Lune est estimée à partir du lieu configuré dans Home Assistant et de l’heure du navigateur.

Les conditions d’une entité météo de Home Assistant modifient le ciel et donnent la direction du vent. La manche à air reflète la vitesse du vent mesurée par le traqueur ou fournie par la météo HA. Clique sur la vitesse pour changer d’unité. Choisis la source météo du site dans la page Flore Solaris ou dans l’éditeur de la carte.

Dans **Paramètres → Appareils et services → Flore Solaris**, ouvre les options du traqueur pour configurer **Puissance et énergie**. Un Flore Solaris avec JSY affiche par défaut le canal 1 et l’énergie du jour. Tu peux choisir le canal 2, sélectionner tes capteurs Home Assistant (Shelly, micro-onduleur ou autre compteur), ou masquer le bloc. Pour additionner plusieurs valeurs, sélectionne des circuits distincts et des compteurs d’énergie de même période.

La scène affiche les mécaniques à axes séparés et à axes combinés de type Eco-Worthy. En cas de perte des données, la carte indique le temps écoulé depuis la dernière position reçue. Le rendu utilise WebGL.

L’intégration lit un Flore Solaris par HTTP sur le réseau local et les autres modèles via leurs entités existantes dans Home Assistant.
