// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (

	"github.com/asciimoo/hister/server/types"
	"gorm.io/gorm"
)

// ImageSettings represents image extraction settings for a specific URL.
type ImageSettings struct {
	gorm.Model
	UserID     uint      `gorm:"not:null" json:"user_id"`
	URL        string    `gorm:"not:null;index:unique_user_url" json:"url"`
	ExtractImages bool     `json:"extractImages"`
	ImageQuality float64  `json:"imageQuality"`
	MaxImages int    `json:"maxImages"`
	MinWidth int    `json:"minWidth"`
	MinHeight int    `json:"minHeight"`
}

// GetImageSettings retrieves image settings for a user and URL.
func GetImageSettings(userID uint, url string) (*ImageSettings, error) {
	var settings ImageSettings
	if err := DB.Where("user_id = ? AND url = ?", userID, url).First(&settings).Error; err != nil {
		if err == gorm.ErrRecordNotFound {
			return nil, nil
		}
		return nil, err
	}
	return &settings, nil
}

// SaveImageSettings saves or updates image settings for a user and URL.
func SaveImageSettings(userID uint, url string, settings types.ImageSettings) error {
	var existing ImageSettings
	if err := DB.Where("user_id = ? AND url = ?", userID, url).First(&existing).Error; err != nil && err != gorm.ErrRecordNotFound {
		return err
	}

	if existing.ID != 0 {
		// Update existing
		existing.ExtractImages = settings.ExtractImages
		existing.ImageQuality = settings.ImageQuality
		existing.MaxImages = settings.MaxImages
		existing.MinWidth = settings.MinWidth
		existing.MinHeight = settings.MinHeight
		return DB.Save(&existing).Error
	}

	// Create new
	newSettings := ImageSettings{
		UserID:        userID,
		URL:           url,
		ExtractImages: settings.ExtractImages,
		ImageQuality:  settings.ImageQuality,
		MaxImages:     settings.MaxImages,
		MinWidth:      settings.MinWidth,
		MinHeight:     settings.MinHeight,
	}
	return DB.Create(&newSettings).Error
}

// DeleteImageSettings deletes image settings for a user and URL.
func DeleteImageSettings(userID uint, url string) error {
	return DB.Where("user_id = ? AND url = ?", userID, url).Delete(&ImageSettings{}).Error
}

// GetAllImageSettings retrieves all image settings for a user.
func GetAllImageSettings(userID uint) ([]ImageSettings, error) {
	var settings []ImageSettings
	if err := DB.Where("user_id = ?", userID).Find(&settings).Error; err != nil {
		return nil, err
	}
	return settings, nil
}
