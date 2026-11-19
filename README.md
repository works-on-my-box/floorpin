# Floorpin

Open service requests as pins on your floor plans, in Jira Service Management.

A coordinator uploads a floor plan image, names the floor, and sees the project's open requests where they are on the floor. Requests without a location are listed next to the plan and can be placed with one click; a pin can be dragged to a new spot.

## Develop

```
npm install
npm test
npm run build
forge deploy -e development
forge install --site <your-site>.atlassian.net --product jira -e development
```

The page appears in the left navigation of a Jira Service Management project as **Floor plan**.
