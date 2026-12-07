# Flore Solaris pour Home Assistant

Une carte 3D pour suivre un traqueur solaire Flore Solaris. Elle affiche la position du panneau, celle du soleil, l’ombre au sol, les fins de course et les mesures disponibles.

## Installation

<!-- ha-marketplace:exclude-start -->
[Ouvrir Flore Solaris dans Home Assistant](https://my.home-assistant.io/redirect/marketplace_repository/?owner=marco-soleil&repository=flore-solaris-ha&category=integration)

1. Dans Home Assistant, ouvre **Paramètres → Marketplace → Ajouter depuis un lien** et colle l’adresse GitHub de ce dépôt.
2. Ouvre **Flore Solaris** dans le Marketplace et sélectionne **Installer**.
<!-- ha-marketplace:exclude-end -->

## Configuration

1. Configure l’intégration et sélectionne ton traqueur dans la liste des appareils détectés. Si besoin, saisis son adresse locale. Renseigne son mot de passe web si son interface est protégée.
2. Ouvre **Flore Solaris** dans le menu latéral pour afficher la page 3D. Si plusieurs traqueurs sont connectés, sélectionne celui que tu veux afficher en haut de la page.

La carte **Flore Solaris** peut aussi être ajoutée à un tableau de bord existant.

L’intégration lit les données existantes par HTTP sur le réseau local. Le modèle mécanique représente un traqueur à axes séparés. L’affichage 3D utilise WebGL.
